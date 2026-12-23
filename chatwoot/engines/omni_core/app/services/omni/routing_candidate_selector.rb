# frozen_string_literal: true

module Omni
  module RoutingCandidateSelector
    EPOCH = Time.utc(1970, 1, 1)

    private

    # Resolves ranked candidates, clearing handover exclusions to start a new round
    # if exclusions left zero claimable candidates while excluded members are still Ready.
    def resolve_and_claim_candidate!(entry)
      winner = claim_candidate_under_lock(ranked_candidates(entry))
      return winner if winner || entry.excluded_ids.empty?

      round_candidates = ranked_candidates(entry, ignore_exclusions: true)
      return nil if round_candidates.empty?

      entry.update!(excluded_user_ids: [])
      claim_candidate_under_lock(round_candidates)
    end

    def ranked_candidates(entry, ignore_exclusions: false)
      workgroup = entry.workgroup
      members = eligible_members(entry, workgroup, ignore_exclusions: ignore_exclusions)
      return [] if members.empty?

      load_counts = open_conversation_counts(members.map(&:user_id))
      within_cap = members.select { |m| load_counts.fetch(m.user_id, 0) < m.effective_concurrency_cap }
      return [] if within_cap.empty?

      sort_candidates(within_cap, workgroup.routing_strategy, load_counts)
    end

    # Locks the agent's presence state and workgroup membership row inside the routing transaction,
    # then re-counts open conversations to prevent concurrent over-assignment past the cap.
    def claim_candidate_under_lock(candidates)
      candidates.find do |member|
        agent_state = Omni::AgentState.lock.find_by(account_id: @account.id, user_id: member.user_id)
        next false unless agent_state&.ready?

        locked_member = Omni::WorkgroupMember.lock.find(member.id)
        next false if member.workgroup.allow_agent_readiness? && !locked_member.agent_ready?

        open_conversation_count_for(member.user_id) < locked_member.effective_concurrency_cap
      end
    end

    def eligible_members(entry, workgroup, ignore_exclusions: false)
      collaborator_ids = Omni::WorkspaceMembership.active
                                                  .where(account_id: @account.id, role: 'collaborator')
                                                  .pluck(:user_id)
      ready_user_ids = Omni::AgentState.for_account(@account.id).ready.pluck(:user_id) - collaborator_ids
      return [] if ready_user_ids.empty?

      scope = workgroup.workgroup_members.where(user_id: ready_user_ids, routable: true).includes(:user)
      scope = scope.where(agent_ready: true) if workgroup.allow_agent_readiness?
      scope = scope.where.not(user_id: entry.excluded_ids) if !ignore_exclusions && entry.excluded_ids.any?

      members = scope.to_a
      required = entry.normalized_required_skills
      return members unless workgroup.routing_strategy == 'skill' && required.any?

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
