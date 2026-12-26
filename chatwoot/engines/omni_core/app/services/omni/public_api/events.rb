# frozen_string_literal: true

module Omni
  module PublicApi
    # From a committed change to a row for each webhook that listens. Called after the commit, for every
    # message of the product: without a listener it costs one small query, and it never breaks the caller.
    module Events
      CONTACT_FIELDS = %w[name email phone_number additional_attributes custom_attributes].freeze
      KINDS = { 'Conversation' => :conversation, 'Message' => :message, 'Contact' => :contact,
                'Omni::Ticket' => :ticket, 'CsatSurveyResponse' => :survey }.freeze

      module_function

      def created(record)
        # Whispers, Notes and system lines are for the team only.
        return if record.is_a?(::Message) && (record.private? || record.activity?)

        emit(record, record.is_a?(::CsatSurveyResponse) ? 'survey.answered' : "#{KINDS[record.class.name]}.created")
      end

      # `changed`: the columns of every save in the transaction, not only of the last one.
      def updated(record, changed)
        case record
        when ::Conversation
          emit(record, 'conversation.assigned') if changed.include?('assignee_id') && record.assignee_id
          emit(record, 'conversation.resolved') if changed.include?('status') && record.resolved?
        when ::Contact then emit(record, 'contact.updated') if changed.intersect?(CONTACT_FIELDS)
        when Omni::Ticket then emit(record, 'ticket.updated')
        when ::CsatSurveyResponse then emit(record, 'survey.answered') if changed.intersect?(%w[rating feedback_message])
        end
      end

      def emit(record, event)
        endpoints = Omni::WebhookEndpoint.listening(record.account_id, event).to_a
        return if endpoints.empty?

        # Read again: columns the database fills (a conversation's number) are not on the saved object.
        fresh = record.class.find_by(id: record.id)
        return unless fresh

        serializer = Serializer.new(Omni::WorkspaceSetting.find_by!(account_id: record.account_id))
        data = serializer.public_send(KINDS.fetch(record.class.name), fresh)
        endpoints.each { |endpoint| deliver(endpoint, event, data) }
      rescue StandardError => e
        Rails.logger.error("[Omni::PublicApi::Events] #{event} not recorded for #{record.class.name} #{record.id}: #{e.class}")
      end

      def deliver(endpoint, event, data)
        Omni::WebhookDelivery.record!(endpoint, event, data)
        Omni::WebhookDeliveryJob.wake(endpoint.account_id) unless endpoint.retry_at&.future?
      end
    end
  end
end
