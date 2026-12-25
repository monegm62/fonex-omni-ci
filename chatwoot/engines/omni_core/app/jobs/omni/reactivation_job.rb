# frozen_string_literal: true

module Omni
  # A company came back: what arrived meanwhile is queued for people, oldest first. Nothing is
  # replied to and no AI or flow is asked about old messages. Safe to run twice.
  class ReactivationJob < ApplicationJob
    queue_as :default

    def perform(account_id)
      account = ::Account.active.find_by(id: account_id)
      return unless account

      Omni::Sla::Sweep.settle_silently(account.id)
      engine = Omni::RoutingEngine.new(account: account)
      waiting(account).find_each(order: :asc) { |conversation| engine.route_conversation!(conversation) }
      Omni::MonitorSnapshotPublisher.notify!(account_id: account.id, reason: 'conversation.updated')
    end

    private

    def waiting(account)
      routed = Omni::RoutingRule.for_account(account.id).enabled_rules.select(:inbox_id)
      queued = Omni::QueueEntry.for_account(account.id).active.select(:conversation_id)
      ::Conversation.where(account_id: account.id, status: :open, assignee_id: nil, inbox_id: routed).where.not(id: queued)
    end
  end
end
