# frozen_string_literal: true

module Omni
  module StoreEvents
    # Adds one event to a campaign of its rule, so the campaign dispatcher applies every sending rule:
    # opt-out, blocks, cooldown, frequency cap, pace, the portfolio's daily limit, restrictions and the
    # delivery reports. Only what a campaign checks when it is made is checked here.
    class Sender
      # Events of one rule share a campaign for this long, so the dispatcher sends them in batches.
      WINDOW = 10.minutes

      # What a shopper typed: WhatsApp makes any address a link, so none may leave from the company's number.
      LINK = %r{(?:https?://|www\.)\S+|\b[\p{L}\d_-]*\p{L}[\p{L}\d_-]*(?:\.[\p{L}\d_-]+)*\.\p{L}{2,}(?:/\S*)?}i

      def initialize(event, rule)
        @event = event
        @rule = rule
      end

      # The queued message, or nil with the reason on the event.
      def call
        reason = refusal
        return skip(reason) if reason

        values = body_values
        button = button_value
        return skip('missing_value') if values.any?(&:blank?) || (@rule.button_value.present? && button.blank?)
        return skip('link_mismatch') if button == :mismatch

        create(values, button)
      end

      private

      def skip(reason)
        @event.skip!(reason)
        nil
      end

      def refusal
        return 'too_old' if data['old_order'] || Time.current - @event.occurred_at > @rule.max_age_minutes.minutes

        stale_reason || recipient_reason || template_reason || consent_reason
      end

      def stale_reason
        return cart_reason if @event.event_type == Omni::StoreEventRule::CART_EVENT

        'later_event' if later_stage?
      end

      def cart_reason
        return 'ordered' if Omni::StoreEvents::CartStop.ordered_since?(@event)

        'replaced' if @event.cart_ref && same_cart.where('id > ?', @event.id).exists?
      end

      def same_cart
        Omni::StoreEvent.where(store_connection_id: @event.store_connection_id, event_type: @event.event_type,
                               cart_ref: @event.cart_ref)
      end

      def later_stage?
        stage = Omni::StoreEvent::STAGES[@event.event_type]
        later = Omni::StoreEvent::STAGES.select { |_type, rank| rank > stage }.keys
        @event.order_ref.present? && Omni::StoreEvent.exists?(
          store_connection_id: @event.store_connection_id, order_ref: @event.order_ref, event_type: later
        )
      end

      def recipient_reason
        return 'no_phone' if data['phone'].blank?

        'already_sent' if Omni::StoreEvent.exists?(store_connection_id: @event.store_connection_id, send_key: send_key)
      end

      def template_reason
        return 'channel_unavailable' unless @rule.channel_config&.enabled
        return 'template_not_approved' unless template

        blocked = Omni::CampaignSendGate.check(config: @rule.channel_config, template_name: template['name'],
                                               language: template['language'], category: @rule.category)
        blocked&.first
      end

      # Marketing only with a consent on record; the dispatcher refuses those who opted out.
      def consent_reason
        return unless @rule.marketing?

        consented = Omni::MarketingConsent.for_account(@event.account_id).active
                                          .exists?(phone_hmac: @event.phone_hmac, category: 'MARKETING')
        'no_consent' unless consented
      end

      def data = @data ||= @event.data

      def template = @template ||= @rule.template_for(data['language'])

      def meta = @meta ||= Omni::WhatsappTemplateSerializer.call(template)

      def send_key
        ref = @event.event_type == Omni::StoreEventRule::CART_EVENT ? @event.cart_ref : @event.order_ref
        "#{@event.event_type}:#{ref.presence || @event.dedupe_key}"
      end

      def body_values
        list = Array(@rule.variables).first(meta[:body_variables].size).map { |name| value(name) }
        list.fill(nil, list.size...meta[:body_variables].size)
      end

      # One line, as Meta wants a parameter.
      def value(name)
        return if name.blank?

        raw = case name
              when 'customer_name' then typed(data['name'], Omni::StoreEvents::Limits::NAME_LENGTH)
              when 'order_number' then @event.order_number
              when 'store_name' then @event.store_connection.name
              when 'items' then typed(items_text, Omni::StoreEvents::Limits::ITEMS_LENGTH)
              else data[name]
              end
        raw.to_s.squish.truncate(Omni::CampaignParamValidator::MAX_BODY_PARAM_LENGTH).presence
      end

      def typed(text, length) = text.to_s.gsub(LINK, ' ').squish.truncate(length)

      def items_text
        Array(data['items']).map { |item| item['quantity'] > 1 ? "#{item['quantity']} x #{item['name']}" : item['name'] }.join(', ')
      end

      # Meta appends the button's value to the fixed part of the template's address: a whole link is cut down
      # to what follows that part, and one that does not start with it cannot be sent.
      def button_value
        raw = value(@rule.button_value)
        return raw unless raw&.match?(%r{\Ahttps?://}i)

        fixed = button_url[/\A.*?(?=\{\{)/].to_s
        rest = raw.delete_prefix(fixed)
        fixed.present? && raw.start_with?(fixed) && rest.present? ? rest : :mismatch
      end

      def button_url
        buttons = Array(template['components']).find { |part| part['type'].to_s.casecmp?('buttons') }.to_h['buttons']
        Array(buttons).map { |button| button['url'].to_s }.find { |url| url.include?('{{') }.to_s
      end

      # The button's value differs per customer, so it travels with the recipient's variables.
      def static_params
        index = meta[:buttons].index { |b| b[:url_has_variable] }
        { 'header_media_url' => @rule.header_media_url.presence, 'button_index' => index }.compact
      end

      # The unique index on the event's send key is what makes it once, not the check above.
      def create(values, button)
        capped = (Omni::StoreEvents::Limits.take(@event.account_id, @event.phone_hmac) unless @rule.marketing?)
        return skip(capped) if capped

        Omni::Campaign.transaction(requires_new: true) do
          campaign = open_campaign
          next skip('phone_daily_cap') unless campaign

          recipient = Omni::CampaignRecipient.create!(
            campaign: campaign, account_id: @event.account_id, phone_e164: data['phone'], phone_hmac: @event.phone_hmac,
            status: 'pending', variables: values + [button].compact
          )
          @event.update!(status: 'queued', reason: nil, send_key: send_key, recipient: recipient)
          recipient
        end
      rescue ActiveRecord::RecordNotUnique
        skip('already_sent')
      end

      # The first campaign of this window that is still open and does not have this number yet, locked.
      def open_campaign
        (1..Omni::StoreEvents::Limits::CAMPAIGNS_PER_PHONE).each do |number|
          campaign = find_or_create_campaign("#{window_key}:#{number}")
          campaign.lock!
          next unless open?(campaign)
          next if campaign.recipients.exists?(phone_e164: data['phone'])

          campaign.update!(status: 'running', completed_at: nil) if campaign.status == 'completed'
          return campaign
        end
        nil
      end

      def open?(campaign)
        return campaign.pause_reason == 'daily_limit' if campaign.status == 'paused'

        %w[running completed].include?(campaign.status)
      end

      def window_key
        "store:#{@rule.id}:#{@rule.updated_at.to_i}:#{template['language']}:#{Time.current.to_i / WINDOW.to_i}"
      end

      def find_or_create_campaign(key)
        Omni::Campaign.find_by(account_id: @event.account_id, idempotency_key: key) || create_campaign!(key)
      end

      def create_campaign!(key)
        config = @rule.channel_config
        Omni::Campaign.transaction(requires_new: true) do
          Omni::Campaign.create!(
            account_id: @event.account_id, channel_config: config, inbox: config.inbox, origin: 'store_event',
            name: "Store messages: #{@rule.event_type}", template_name: template['name'],
            template_language: template['language'], template_category: @rule.category, template_snapshot: template,
            parameter_format: meta[:parameter_format], static_params: static_params,
            status: 'running', started_at: Time.current, idempotency_key: key,
            request_fingerprint: Digest::SHA256.hexdigest(key)
          )
        end
      rescue ActiveRecord::RecordNotUnique, ActiveRecord::RecordInvalid
        # Another job made it a moment ago.
        Omni::Campaign.find_by!(account_id: @event.account_id, idempotency_key: key)
      end
    end
  end
end
