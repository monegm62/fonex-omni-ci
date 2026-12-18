# frozen_string_literal: true

module Omni
  class QueueDrainJob < ApplicationJob
    queue_as :default

    def perform(account_id, workgroup_id = nil)
      account = ::Account.find_by(id: account_id)
      return unless account

      engine = Omni::RoutingEngine.new(account: account)
      if workgroup_id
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
