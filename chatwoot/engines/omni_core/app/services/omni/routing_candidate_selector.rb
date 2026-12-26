# frozen_string_literal: true

module Omni
  module RoutingCandidateSelector
    EPOCH = Time.utc(1970, 1, 1)

    private

    # Resolves ranked candidates, clearing handover exclusions to start a new round
    # if exclusions left zero claimable candidates while excluded members are still Ready.
    def resolve_and_claim_candidate!(entry)
      winner = claim_candidate_under_lock(ranked_candidates(entry), entry)
      return winner if winner || entry.excluded_ids.empty?

      round_candidates = ranked_candidates(entry, excluded: [])
      return nil if round_candidates.empty?

      entry.update!(excluded_user_ids: [])
      claim_candidate_under_lock(round_candidates, entry)
    end

    def ranked_candidates(entry, excluded: entry.excluded_ids)
      workgroup = entry.workgroup
      members = eligible_members(entry, workgroup, excluded: excluded)
      return [] if members.empty?

      user_ids = members.map(&:user_id)
      load_counts = open_conversation_counts(user_ids)
      within_cap = filter_within_capacity(members, load_counts, entry)
      return [] if within_cap.empty?

      sort_candidates(within_cap, workgroup.routing_strategy, load_counts)
    end

    def filter_within_capacity(members, load_counts, entry)
      cap_cfg = Omni::AgentCapacity.settings_for(@account.id)
      return members.select { |m| load_counts.fetch(m.user_id, 0) < m.effective_concurrency_cap } unless cap_cfg[:check_on_agents_capacity]

      medium = Omni::AgentCapacity.medium_for(entry.conversation)
      user_ids = members.map(&:user_id)
      medium_counts = Omni::AgentCapacity.open_counts_by_medium(account_id: @account.id, user_ids: user_ids)
      memberships = Omni::WorkspaceMembership.active.where(account_id: @account.id, user_id: user_ids).index_by(&:user_id)

      members.select do |m|
        next false unless load_counts.fetch(m.user_id, 0) < m.effective_concurrency_cap

        emp_cap = Omni::AgentCapacity.employee_limit_for(
          membership: memberships[m.user_id], medium: medium, default_capacity: cap_cfg[:agents_capacity]
        )
        limit = Omni::AgentCapacity.effective_limit(workgroup_cap: m.effective_concurrency_cap, employee_cap: emp_cap)
        medium_counts[m.user_id][medium] < limit
      end
    end

    # Locks the agent's presence state and workgroup membership row inside the routing transaction,
    # then re-counts open conversations to prevent concurrent over-assignment past the cap.
    def claim_candidate_under_lock(candidates, entry)
      cap_cfg = Omni::AgentCapacity.settings_for(@account.id)
      medium = cap_cfg[:check_on_agents_capacity] ? Omni::AgentCapacity.medium_for(entry.conversation) : nil

      candidates.find do |member|
        agent_state = Omni::AgentState.lock.find_by(account_id: @account.id, user_id: member.user_id)
        next false unless agent_state&.ready?

        locked_member = Omni::WorkgroupMember.lock.find(member.id)
        next false if member.workgroup.allow_agent_readiness? && !locked_member.agent_ready?
        next false unless open_conversation_count_for(member.user_id) < locked_member.effective_concurrency_cap

        next true unless cap_cfg[:check_on_agents_capacity]

        membership = Omni::WorkspaceMembership.active.find_by(account_id: @account.id, user_id: member.user_id)
        emp_cap = Omni::AgentCapacity.employee_limit_for(
          membership: membership, medium: medium, default_capacity: cap_cfg[:agents_capacity]
        )
        limit = Omni::AgentCapacity.effective_limit(
          workgroup_cap: locked_member.effective_concurrency_cap, employee_cap: emp_cap
        )
        Omni::AgentCapacity.open_count_for_medium(account_id: @account.id, user_id: member.user_id, medium: medium) < limit
      end
    end

    def eligible_members(entry, workgroup, excluded:)
      collaborator_ids = Omni::WorkspaceMembership.collaborator_users(@account.id).pluck(:id)
      ready_user_ids = Omni::AgentState.for_account(@account.id).ready.pluck(:user_id) - collaborator_ids
      return [] if ready_user_ids.empty?

      scope = workgroup.workgroup_members.where(user_id: ready_user_ids, routable: true).includes(:user)
      scope = scope.where(agent_ready: true) if workgroup.allow_agent_readiness?
      scope = scope.where.not(user_id: excluded) if excluded.any?

      without_rated_agent(entry, with_skills(entry, scope.to_a))
    end

    def with_skills(entry, members)
      required = entry.normalized_required_skills
      return members unless entry.workgroup.routing_strategy == 'skill' && required.any?

      members.select { |m| (required - m.normalized_skills).empty? }
    end

    def open_conversation_counts(user_ids)
      return {} if user_ids.empty?

      ::Conversation.where(account_id: @account.id, status: :open, assignee_id: user_ids)
                    .group(:assignee_id)
                    .count
    end

    def open_conversation_count_for(user_id)
      ::Conversation.where(account_id: @account.id, status: :open, assignee_id: user_id).count
    end

    def sort_candidates(candidates, strategy, load_counts)
      candidates.sort_by do |member|
        load = load_counts.fetch(member.user_id, 0)
        last_at = member.last_assigned_at || EPOCH
        if strategy == 'round_robin'
          [last_at, load, member.user_id]
        else
          [load, last_at, member.user_id]
        end
      end
    end
  end
end
