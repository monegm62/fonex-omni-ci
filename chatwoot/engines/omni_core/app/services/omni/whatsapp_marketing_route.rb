# frozen_string_literal: true

module Omni
  # The one choice of the address a WhatsApp message leaves by: marketing templates go to Meta's Marketing
  # Messages API when the business account is on it, everything else to the Cloud API. What Meta says about
  # it, with the pages: docs/phase-9-marketing-messages-api.md.
  class WhatsappMarketingRoute
    ROUTES = %w[automatic marketing_messages cloud_api].freeze
    # What this keeps on the number (provider_config): the admin's choice, Meta's answer, the account to charge.
    ROUTE_KEY = 'marketing_route'
    STATE_KEY = 'marketing_api'
    MESSAGING_ACCOUNT_KEY = 'messaging_account_id'
    MESSAGING_ACCOUNT_FORMAT = /\A\d{5,30}\z/

    CLOUD = 'messages'
    MARKETING = 'marketing_messages'
    # From this day the Cloud API refuses the marketing templates of every account.
    CLOUD_CLOSES = Time.utc(2027, 10, 13).freeze

    # Meta's refusals that depend on the address. With each of them nothing was sent.
    CLOUD_OFF = '131063'
    NOT_READY = %w[134101 134102].freeze
    WRONG_ADDRESS = %w[131055 134100].concat(NOT_READY).freeze
    # A new template takes up to ten minutes to reach the Marketing Messages API.
    REST = 10.minutes

    RECHECK_AFTER = 1.day
    RETRY_CHECK_AFTER = 1.hour
    TIMEOUT = 10

    # Yields the address (the last part of the path) and the body, and returns the block's answer. The block
    # runs a second time only after a refusal above, never after an answer that did not come.
    def self.deliver(channel:, body:, marketing:, &)
      new(channel).deliver(body, marketing: marketing, &)
    end

    # Meta answers 500 to an account that is not ready for the Marketing Messages API; nothing was sent.
    def self.not_ready?(answer)
      answer['error'].is_a?(Hash) && NOT_READY.include?(answer['error']['code'].to_s)
    end

    def initialize(channel)
      @channel = channel
    end

    def deliver(body, marketing:, &)
      body = body.merge(messaging_account_id: messaging_account_id) if messaging_account_id
      return plain(body, &) unless marketing

      Omni::WhatsappTemplateSyncJob.request_for(@channel) if stale?
      template = body[:template].values_at(:name, :language).to_json
      first = resting?(template) ? CLOUD : address
      response = ask(first, body, &)
      second = other_address(first, response, template)
      return response unless second

      answer = ask(second, body, &)
      return answer unless refusal(answer) == CLOUD_OFF && first == MARKETING

      remember('cloud_off' => true)
      response
    end

    # The address of the next marketing template.
    def address
      return { 'marketing_messages' => MARKETING, 'cloud_api' => CLOUD }.fetch(route) unless automatic?
      return MARKETING if state['cloud_off'] || state['status'] == 'ONBOARDED'

      # After the last day an account known as not ready still tries the old address, until Meta refuses it there.
      cloud_closed? && !state['status'] ? MARKETING : CLOUD
    end

    def route
      ROUTES.include?(config[ROUTE_KEY]) ? config[ROUTE_KEY] : 'automatic'
    end

    def messaging_account_id = config[MESSAGING_ACCOUNT_KEY].presence

    # What the channel's settings show. missing: what still keeps the account off the Marketing Messages API.
    def summary
      { route: route, address: address, missing: missing, checked_at: state['checked_at'] }
    end

    # Only for this number: the account that is charged, and the admin's choice.
    def configure!(route: nil, messaging_account_id: nil)
      changes = { ROUTE_KEY => route, MESSAGING_ACCOUNT_KEY => messaging_account_id }.compact
      return if changes.empty?

      # Not through a save: that checks the channel against Meta again.
      ::Channel::Whatsapp.where(id: @channel.id).update_all(['provider_config = provider_config || ?::jsonb', changes.to_json])
      @channel.reload
    end

    # Asks Meta whether the account is on the Marketing Messages API and keeps the answer for all its numbers.
    def refresh!
      return if waba.blank?

      response = HTTParty.get(
        MetaGraph.url(waba, host: ENV.fetch('WHATSAPP_CLOUD_BASE_URL', 'https://graph.facebook.com')),
        query: { fields: 'marketing_messages_onboarding_status,disable_marketing_messages_on_cloud_api' },
        headers: { 'Authorization' => "Bearer #{config['api_key']}" }, timeout: TIMEOUT
      )
      answer = response.parsed_response
      return failed_check! unless response.success? && answer.is_a?(Hash)

      remember('status' => answer['marketing_messages_onboarding_status'].presence,
               'cloud_off' => answer['disable_marketing_messages_on_cloud_api'] == true,
               'checked_at' => Time.current.iso8601, 'failed' => false)
    rescue StandardError => e
      Rails.logger.warn("[Omni::WhatsappMarketingRoute] check failed channel_id=#{@channel.id} error=#{e.class}")
      failed_check!
    end

    private

    # A template of another category. Refused as marketing: Meta changed its category, and consent was not
    # asked for that, so it is not sent the other way; the new category is fetched.
    def plain(body)
      response = yield(CLOUD, body)
      Omni::WhatsappTemplateSyncJob.request_for(@channel) if refusal(response) == CLOUD_OFF
      response
    end

    def ask(address, body)
      return yield(address, body) unless address == MARKETING

      response = yield(address, state['no_callback'] ? body.except(:biz_opaque_callback_data) : body)
      return response unless unknown_field?(response, 'biz_opaque_callback_data')

      # Meta's page for this address does not name our reference; without it reports are matched by message id.
      remember('no_callback' => true)
      yield(address, body.except(:biz_opaque_callback_data))
    end

    # Where the message can still go after a refusal, or nil.
    def other_address(first, response, template)
      return unless automatic?

      code = refusal(response)
      if first == CLOUD
        remember('cloud_off' => true) if code == CLOUD_OFF
        return (MARKETING if code == CLOUD_OFF)
      end
      return if cloud_closed? || !(WRONG_ADDRESS.include?(code) || unknown_field?(response, MESSAGING_ACCOUNT_KEY))

      # The next messages with this template do not ask in vain.
      rest!(template)
      CLOUD
    end

    # The code of an answer that proves that nothing was sent. A 5xx proves it only with the codes that Meta
    # documents for it.
    def refusal(response)
      return if response.code < 400

      error = response.parsed_response
      error = error['error'] if error.is_a?(Hash)
      code = error['code'].to_s if error.is_a?(Hash)
      code if response.code < 500 || NOT_READY.include?(code)
    rescue JSON::ParserError
      nil # not an answer of Meta's API, so not a refusal either
    end

    def unknown_field?(response, name)
      refusal(response) == '100' && response.parsed_response.to_json.include?(name)
    end

    # A number fixed to the Cloud API follows Meta like the others once that address is closed.
    def automatic?
      route == 'automatic' || (route == 'cloud_api' && Time.current >= CLOUD_CLOSES)
    end

    def cloud_closed?
      state['cloud_off'] || Time.current >= CLOUD_CLOSES
    end

    def missing
      return if state['status'] == 'ONBOARDED'
      return state['failed'] ? 'check_failed' : 'not_checked' unless state['status']

      state['status'] == 'ELIGIBLE' ? 'terms' : 'not_eligible'
    end

    def stale?
      return false if waba.blank?
      return true unless state['checked_at']

      Time.zone.parse(state['checked_at']) < (state['failed'] ? RETRY_CHECK_AFTER : RECHECK_AFTER).ago
    end

    # The last known answer stays: Meta not answering says nothing about the account.
    def failed_check!
      remember('checked_at' => Time.current.iso8601, 'failed' => true)
    end

    def resting?(template)
      automatic? && address == MARKETING && !cloud_closed? && ::Redis::Alfred.exists?(rest_key(template))
    end

    def rest!(template)
      ::Redis::Alfred.set(rest_key(template), 1, ex: REST.to_i)
    end

    def rest_key(template)
      "omni:wa_marketing:rest:#{@channel.account_id}:#{waba}:#{Digest::SHA256.hexdigest(template)}"
    end

    def config = @channel.provider_config || {}

    def waba = config['business_account_id'].to_s

    # Another business account starts without an answer.
    def state
      saved = config[STATE_KEY]
      saved.is_a?(Hash) && saved['waba'] == waba ? saved : {}
    end

    # For every number of the account in this workspace, never beyond it: an admin types the account's id.
    # Only the changed keys are written: another job may have learned something since this number was loaded.
    def remember(changes)
      saved = "provider_config->'#{STATE_KEY}'"
      ::Channel::Whatsapp
        .where(account_id: @channel.account_id, provider: 'whatsapp_cloud')
        .where("provider_config->>'business_account_id' = ?", waba)
        .update_all(["provider_config = jsonb_set(provider_config, '{#{STATE_KEY}}', " \
                     "(CASE WHEN #{saved}->>'waba' = ? THEN #{saved} ELSE '{}'::jsonb END) || ?::jsonb)",
                     waba, changes.merge('waba' => waba).to_json])
      @channel.reload
    end
  end
end
