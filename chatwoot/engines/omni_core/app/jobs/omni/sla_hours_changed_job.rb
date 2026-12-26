# frozen_string_literal: true

module Omni
  # Hours or time zone changed: running business-hours clocks get their new due times.
  class SlaHoursChangedJob < ApplicationJob
    queue_as :low

    def perform(account_id)
      return unless Omni::Sla.enabled?(account_id)

      account = ::Account.find(account_id)
      running = Omni::SlaTarget.where(account_id: account_id, state: 'running', breached_at: nil, business_hours: true)
      running.distinct.pluck(:conversation_id).each do |conversation_id|
        conversation = ::Conversation.find_by(id: conversation_id, account_id: account.id)
        Omni::Sla::Clock.new(conversation).recompute if conversation
      end
    end
  end
end
