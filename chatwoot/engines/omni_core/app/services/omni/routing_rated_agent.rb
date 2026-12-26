# frozen_string_literal: true

module Omni
  # Mixed into RoutingEngine: a chat whose customer asked for another person after a bad rating.
  module RoutingRatedAgent
    private

    # An agent the customer rated badly stays out of every round, however the entry was made: others get the
    # chat, or it waits for them. Only where nobody else can ever get it do they get it again.
    def without_rated_agent(entry, members)
      return members if members.empty?

      rated = Omni::Csat::AgentRequest.rated_agent_id(entry.conversation)
      return members unless members.any? { |m| m.user_id == rated } && colleague_for?(entry, rated)

      members.reject { |m| m.user_id == rated }
    end

    # Away, busy or paused counts: they come back.
    def colleague_for?(entry, user_id)
      others = entry.workgroup.workgroup_members.where(routable: true).where.not(user_id: user_id).to_a
      with_skills(entry, others).any? do |member|
        Omni::WorkspaceMembership.may_own_conversations?(@account.id, member.user_id) && takes_medium?(entry, member.user_id)
      end
    end

    def takes_medium?(entry, user_id)
      cap_cfg = Omni::AgentCapacity.settings_for(@account.id)
      return true unless cap_cfg[:check_on_agents_capacity]

      Omni::AgentCapacity.employee_limit_for(
        membership: Omni::WorkspaceMembership.active.find_by(account_id: @account.id, user_id: user_id),
        medium: Omni::AgentCapacity.medium_for(entry.conversation), default_capacity: cap_cfg[:agents_capacity]
      ).positive?
    end
  end
end
