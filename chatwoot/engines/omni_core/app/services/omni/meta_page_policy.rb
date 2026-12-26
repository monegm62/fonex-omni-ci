# frozen_string_literal: true

module Omni
  # What Meta decided about a Page: a warning, a block, or its end. The admins are told once, and
  # while a Page is blocked the product sends nothing there by itself: people get the conversations.
  # https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks/webhook-events/messaging_policy_enforcement
  # https://developers.facebook.com/documentation/pages-api/integrity-webhook
  module MetaPagePolicy
    ACTIONS = { 'warning' => 'warning', 'block' => 'block', 'restricted' => 'block', 'suspended' => 'block',
                'unblock' => 'unblock', 'ok' => 'unblock' }.freeze
    # Only these stop what we send. A Page that may not post, or anything we do not know, is shown.
    MESSAGING = %w[page_messaging page_messaging_api].freeze

    module_function

    def event?(event)
      event.key?('policy_enforcement') ||
        (event['status'].is_a?(String) && event.keys.intersect?(%w[restrictions violations action_events]))
    end

    # false when it is nobody's.
    def record!(configs, event)
      return false if configs.empty?

      action, ends, detail = read(event)
      configs.group_by(&:account_id).each_value { |channels| apply!(channels, action, ends, detail, event) }
      true
    end

    # => what it means for us ('warning', 'block', 'unblock', or 'restricted': shown, but we go on
    # sending), until when, and Meta's own word where ours says less.
    def read(event)
      status = (event.dig('policy_enforcement', 'action') || event['status']).to_s.downcase
      restrictions = Array(event['restrictions']).grep(Hash)
      messaging, others = restrictions.partition { |restriction| MESSAGING.include?(restriction['feature']) }
      active = messaging.reject { |restriction| restriction['status'] == 'UNRESTRICTED' }
      return ['block', end_of(active), nil] if active.any?
      return ['unblock', nil, nil] if messaging.any?

      known = ACTIONS[status]
      return ['warning', nil, status.truncate(100)] unless known
      return ['restricted', nil, others.pluck('feature').join(', ').truncate(100)] if known == 'block' && others.any?

      [known, nil, nil]
    end

    def end_of(restrictions)
      restrictions.filter_map { |restriction| restriction['expiration_time'] }.map(&:to_i).max&.then { |at| Time.zone.at(at) }
    end

    # One of the two kinds of event counts in milliseconds, the other in seconds.
    def time_of(event)
      at = event['timestamp'].to_f
      at /= 1000 if at > 100_000_000_000
      at.positive? ? [Time.zone.at(at), Time.current].min : Time.current
    end

    def apply!(channels, action, ends, detail, event)
      at = time_of(event)
      state = { 'block' => { meta_blocked_at: Time.current, meta_blocked_until: ends, meta_policy_at: at },
                'unblock' => { meta_blocked_at: nil, meta_blocked_until: nil, meta_policy_at: at } }[action]
      newer = Omni::ChannelConfig.where(id: channels.map(&:id)).where('meta_policy_at IS NULL OR meta_policy_at <= ?', at)
      # What is only shown does not move the time: a block that comes after it still counts.
      return if (state ? newer.update_all(state) : newer.count).zero?

      channel = channels.first
      return unless first_time?(channel, action, event)

      Omni::AuditLog.record!(
        action: action == 'unblock' ? 'meta.page_policy_lifted' : 'meta.page_policy_enforcement', account_id: channel.account_id,
        target_type: 'Omni::ChannelConfig', target_id: channel.id,
        metadata: { action: action, restriction: detail, channel: channel.inbox.name, channel_kind: channel.channel_kind,
                    external_account_id: channel.external_account_id }.compact
      )
    end

    # Meta repeats a webhook until it is answered in time.
    def first_time?(channel, action, event)
      ::Redis::Alfred.set("omni:meta_policy:#{channel.id}:#{action}:#{event['timestamp']}", 1, nx: true, ex: 1.day)
    end
  end
end
