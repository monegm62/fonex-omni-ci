# frozen_string_literal: true

module Omni
  # While a company is not active nothing runs for it and nothing is sent: no rule, bot, webhook,
  # notification, greeting or away message. The messages themselves are stored as usual.
  module CompanySilence
    LISTENERS = %w[AgentBotListener AutomationRuleListener CampaignListener CsatSurveyListener HookListener
                   NotificationListener WebhookListener].freeze

    # Prepended to Message.
    module MessageHooks
      private

      def execute_message_template_hooks
        super if Omni::CompanyStatus.active?(account_id)
      end
    end

    # Prepended to ActionCableBroadcastJob: no person of a company that is not active is told
    # anything, also one who is signed in to another company. Customers' widgets still are.
    module LiveSilence
      def perform(members, event_name, data, **options)
        account_id = data[:account_id]
        members = ::ContactInbox.where(pubsub_token: members).pluck(:pubsub_token) if account_id && !CompanyStatus.active?(account_id)
        super
      end
    end

    # Prepended to Account: every way of changing the state (the owner, the console) refreshes the cache.
    module CacheState
      def self.prepended(base)
        base.after_commit :omni_write_company_state, on: %i[create update]
      end

      private

      def omni_write_company_state
        Omni::CompanyStatus.write_cache!(self) if previously_new_record? || saved_change_to_status?
      end
    end

    class << self
      def install!
        LISTENERS.each { |name| silence(name.constantize) }
        ::Message.prepend(MessageHooks) unless ::Message.include?(MessageHooks)
        ::Account.prepend(CacheState) unless ::Account.include?(CacheState)
        ::ActionCableBroadcastJob.prepend(LiveSilence) unless ::ActionCableBroadcastJob.include?(LiveSilence)
      end

      def silent?(event)
        record = event.data.values_at(:message, :conversation, :contact, :notification, :account, :contact_inbox).compact.first
        account_id = account_of(record)
        account_id.present? && !Omni::CompanyStatus.active?(account_id)
      end

      private

      # The widget's own events carry the contact's inbox session only.
      def account_of(record)
        case record
        when ::Account then record.id
        when ::ContactInbox then record.inbox&.account_id
        else record.try(:account_id)
        end
      end

      def silence(listener)
        return if listener.instance_variable_get(:@omni_silenced)

        methods = listener.public_instance_methods(false)
        quiet = Module.new do
          methods.each do |name|
            define_method(name) { |event| super(event) unless Omni::CompanySilence.silent?(event) }
          end
        end
        listener.prepend(quiet)
        listener.instance_variable_set(:@omni_silenced, true)
      end
    end
  end
end
