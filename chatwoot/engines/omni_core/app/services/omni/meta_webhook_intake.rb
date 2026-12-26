# frozen_string_literal: true

module Omni
  # One signed webhook of a Page or an Instagram account. A Meta app keeps one callback address for
  # each, so messages, comments and policy events come together, at whichever address was typed in:
  # every address of ours hands its body to this.
  #
  # Each event is taken only for channels whose app signed the body. Two companies can hold two apps,
  # so one company's secret must never open another one's channel.
  class MetaWebhookIntake
    # Meta can send the copy of our own message before its answer to the send reached us.
    ECHO_DELAY = 2.seconds
    # Meta sends at most 1000 at once; account ids are looked up before a signature can be asked for.
    MAX_EVENTS = 1000

    def initialize(raw_body:, signature:)
      @raw_body = raw_body.to_s
      @signature = signature.to_s
      payload = JSON.parse(@raw_body.presence || '{}')
      payload = {} unless payload.is_a?(Hash)
      @object = payload['object'].to_s.downcase
      @entries = Array(payload['entry']).grep(Hash)
      # Each secret is read, and each signature made, once: a body can hold 1000 events.
      @signed_with = {}
      @signed_for = {}
      @installation_secrets = {}
    end

    # An entry without events counts as one.
    def too_large?
      @entries.sum { |entry| [events(entry).size + Array(entry['changes']).size, 1].max } > MAX_EVENTS
    end

    # The installation's app may also send for accounts nobody here has connected: accepted, not used.
    def signed?
      return false if too_large?

      configs.any? { |config| signed_for?(config) } || installation_signed?
    end

    # Whether the body names an account that is connected here.
    def known? = configs.any?

    # Answered with an error. An app that also serves other channels here still sends events of an account
    # that is no longer connected: refused, Meta would in the end stop the webhooks of that app.
    def refused?
      too_large? || !(signed? || (!known? && signed_by_an_app_in_use?))
    end

    # How many events were taken.
    def call
      log_accounts_without_channel
      @entries.sum { |entry| take_messages(entry) + take_changes(entry) }
    end

    private

    def signed_by?(secret)
      @signed_with.fetch(secret) do
        @signed_with[secret] = Omni::MetaCommentsWebhookService.valid_signature?(
          raw_body: @raw_body, signature_header: @signature, app_secret: secret
        )
      end
    end

    def signed_by_an_app_in_use?
      Omni::ChannelConfig.where(channel_kind: Omni::ChannelMetaConcern::KINDS).find_each
                         .any? { |config| signed_by?(config.credentials['app_secret']) }
    end

    def signed_for?(config)
      @signed_for.fetch(config.id) do
        @signed_for[config.id] = signed_by?(config.credentials['app_secret']) ||
                                 installation_signed?(Omni::ChannelMetaConcern::INSTALLATION_SECRETS.fetch(config.channel_kind))
      end
    end

    def installation_signed?(names = Omni::ChannelMetaConcern::INSTALLATION_SECRETS.values.flatten.uniq)
      names.any? do |name|
        signed_by?(@installation_secrets.fetch(name) { @installation_secrets[name] = GlobalConfigService.load(name, nil) })
      end
    end

    def configs
      @configs ||= Omni::ChannelConfig.where(channel_kind: Omni::ChannelMetaConcern::KINDS, external_account_id: account_ids)
                                      .order(:id).to_a
    end

    def account_ids
      @account_ids ||= @entries.flat_map { |entry| [entry['id'], *events(entry).map { |event| account_id(event, entry) }] }
                               .compact.map(&:to_s).uniq
    end

    # Ids only. Otherwise a typo in a Page ID or a wrong secret looks like a quiet channel.
    def log_accounts_without_channel
      without = account_ids - configs.select { |config| signed_for?(config) }.map(&:external_account_id)
      return if without.empty?

      Rails.logger.warn("[MetaWebhookIntake] #{@object} events for accounts without a channel: #{without.first(10).join(',')}")
    end

    def signed_configs(kinds, external_id)
      configs.select do |config|
        kinds.include?(config.channel_kind) && config.external_account_id == external_id.to_s && signed_for?(config)
      end
    end

    # "standby": what the customer writes while another app holds the chat. We keep it and stay silent.
    def events(entry)
      messaging = Array(entry['messaging']).grep(Hash)
      return messaging if messaging.any?

      Array(entry['standby']).grep(Hash).map { |event| event.merge('omni_standby' => true) }
    end

    # Our side of the event; a business_integrity event names nobody but the entry.
    def account_id(event, entry)
      side = event.dig('message', 'is_echo') ? 'sender' : 'recipient'
      event.dig(side, 'id') || entry['id']
    end

    def take_messages(entry)
      events(entry).group_by { |event| account_id(event, entry) }.sum do |id, group|
        @object == 'instagram' ? take_instagram(entry, id, group) : group.count { |event| take_page_event(id, event) }
      end
    end

    # One event Meta adds or changes must not make the address fail: Meta would send the whole body
    # again and, after an hour of that, unsubscribe the Page.
    def take_page_event(page_id, event)
      if Omni::MetaPagePolicy.event?(event)
        return Omni::MetaPagePolicy.record!(signed_configs(%w[messenger facebook_comments], page_id), event)
      end

      channels = signed_configs(%w[messenger], page_id)
      return false if channels.empty?

      Facebook::Messenger::Bot.receive(event.merge(Integrations::Facebook::MessageParser::INBOXES_KEY => channels.map(&:inbox_id)))
      true
    rescue Facebook::Messenger::Incoming::UnknownPayload
      Rails.logger.info("[MetaWebhookIntake] event skipped: #{(event.keys - %w[sender recipient timestamp]).join(',')}")
      false
    end

    # An Instagram account is connected once in the whole installation (unique index).
    def take_instagram(entry, instagram_id, group)
      connected = configs.any? { |config| config.channel_kind == 'instagram_dm' && config.external_account_id == instagram_id.to_s }
      return 0 unless connected ? signed_configs(%w[instagram_dm], instagram_id).any? : installation_signed?

      key = entry['messaging'].present? ? 'messaging' : 'standby'
      job = Webhooks::InstagramEventsJob
      job = job.set(wait: ECHO_DELAY) if group.any? { |event| event.dig('message', 'is_echo') }
      job.perform_later([entry.except('changes', 'messaging', 'standby').merge(key => group).with_indifferent_access])
      group.size
    end

    def take_changes(entry)
      comments = Omni::MetaCommentsWebhookService.extract_events('object' => @object, 'entry' => [entry])
      taken = comments.count { |event| take_comment(event) }
      # "Send test event" in Meta's app dashboard.
      test = @object == 'instagram' && installation_signed? && Array(entry['changes']).any? { |change| change['field'] == 'messages' }
      Webhooks::InstagramEventsJob.perform_later([entry.with_indifferent_access]) if test
      taken
    end

    # Companies that share one app share its secret: then the one whose token opens the Page is meant.
    def take_comment(event)
      channels = signed_configs([event[:channel_kind]], event[:external_account_id]).select(&:enabled)
      channel = channels.find { |config| config.account_proof == 'verified' } ||
                channels.find { |config| config.account_proof != 'mismatch' }
      return false unless channel

      Omni::MetaCommentIngestJob.perform_later(channel.id, event.stringify_keys)
      true
    end
  end
end
