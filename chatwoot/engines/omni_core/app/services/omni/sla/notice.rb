# frozen_string_literal: true

module Omni
  module Sla
    # Tells the assigned agent and the workgroup's supervisors, and refreshes the screens that show the conversation.
    class Notice
      EVENT = 'omni.sla.changed'
      TITLES = {
        'en' => { 'warning' => 'Due soon', 'late' => 'Breached' },
        'ar' => { 'warning' => 'أوشك على التجاوز', 'late' => 'تم تجاوز المهلة' }
      }.freeze

      def initialize(target, level)
        @target = target
        @level = level
        @conversation = ::Conversation.find_by(id: target.conversation_id, account_id: target.account_id)
      end

      def deliver
        return unless @conversation

        audience = Omni::ConversationAudience.new(@conversation)
        told = notify? ? recipients(audience).to_a : []
        broadcast(audience.users.where.not(id: told.map(&:id)).to_a, notify: false)
        broadcast(told, notify: true)
        told.each { |user| push(user) }
      end

      private

      def notify?
        terms = Omni::SlaConversation.where(conversation_id: @conversation.id).pick(:terms) || {}
        terms[@level == 'warning' ? 'notify_warning' : 'notify_breach'] == true
      end

      def recipients(audience)
        audience.users.where(id: supervisor_ids + [@conversation.assignee_id].compact)
      end

      def supervisor_ids
        members = Omni::WorkgroupMember.where(workgroup_id: @target.workgroup_id).pluck(:user_id)
        Omni::WorkspaceMembership.active.where(account_id: @target.account_id, role: 'supervisor', user_id: members).pluck(:user_id)
      end

      def broadcast(users, notify:)
        tokens = users.filter_map(&:pubsub_token)
        return if tokens.empty?

        ::ActionCableBroadcastJob.perform_later(tokens, EVENT, {
                                                  account_id: @target.account_id, id: @conversation.id,
                                                  conversation_id: @conversation.display_id, level: @level,
                                                  kind: @target.kind, policy: @target.policy_name, notify: notify
                                                })
      end

      def push(user)
        key = ::VapidService.public_key
        return unless key

        user.notification_subscriptions.where(subscription_type: :browser_push).find_each do |subscription|
          next unless subscription.supported_browser_push_endpoint?

          send_push(subscription, key)
        end
      end

      def send_push(subscription, public_key)
        attributes = subscription.subscription_attributes
        url = "/app/service-desk/inbox?display_id=#{@conversation.display_id}"
        WebPush.payload_send(
          message: JSON.generate(title: title, body: "##{@conversation.display_id} · #{@target.policy_name}", url: url,
                                 tag: "omni_sla_#{@conversation.display_id}_#{@target.id}"),
          endpoint: attributes['endpoint'], p256dh: attributes['p256dh'], auth: attributes['auth'],
          vapid: { subject: ENV.fetch('FRONTEND_URL', 'http://localhost'), public_key: public_key,
                   private_key: ::VapidService.private_key },
          ssl_timeout: 5, open_timeout: 5, read_timeout: 5
        )
      rescue WebPush::ExpiredSubscription, WebPush::InvalidSubscription, WebPush::Unauthorized
        subscription.destroy!
      rescue StandardError => e
        Rails.logger.warn("[Omni::Sla::Notice] push failed: #{e.class}")
      end

      def title
        locale = @conversation.account.locale.to_s
        TITLES.fetch(locale, TITLES['en']).fetch(@level)
      end
    end
  end
end
