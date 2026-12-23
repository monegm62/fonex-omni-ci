# frozen_string_literal: true

module Omni
  class QueueDrainJob < ApplicationJob
    queue_as :default

    # agent_id: drain the queues of one freed agent's workgroups (enqueued on
    # resolve/snooze so the agent's request never runs the drain itself).
    def perform(account_id, workgroup_id = nil, agent_id: nil)
      account = ::Account.find_by(id: account_id)
      return unless account

      engine = Omni::RoutingEngine.new(account: account)
      if agent_id
        agent = ::User.find_by(id: agent_id)
        engine.drain_for_agent!(agent) if agent
      elsif workgroup_id
        workgroup = Omni::Workgroup.for_account(account.id).find_by(id: workgroup_id)
        engine.drain_workgroup!(workgroup) if workgroup
      else
        Omni::Workgroup.for_account(account.id).order(priority: :asc, id: :asc).to_a.each do |wg|
          engine.drain_workgroup!(wg)
        end
      end
    end
  end
end
