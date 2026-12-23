# frozen_string_literal: true

module Omni
  class RoutingEngine
    include Omni::RoutingCandidateSelector
    include Omni::RoutingEventRecorder
    include Omni::RoutingAgentRelease

    def initialize(account:)
      @account = account
    end

    def route_conversation!(conversation, workgroup: nil, priority_override: nil, required_skills: nil)
      return nil unless conversation.open?

      rule = workgroup ? nil : matching_rule_for(conversation)
      target_workgroup = workgroup || rule&.workgroup
      return nil unless target_workgroup

      entry = enqueue_conversation!(
        conversation: conversation,
        workgroup: target_workgroup,
        rule: rule,
        priority: priority_override || rule&.effective_priority || target_workgroup.priority,
        skills: required_skills.nil? ? (rule&.required_skills || []) : Array(required_skills)
      )
      assign_next_agent!(entry)
      entry.reload
    end

    def assign_next_agent!(queue_entry, now: Time.current)
      ActiveRecord::Base.transaction do
        entry = Omni::QueueEntry.lock.find(queue_entry.id)
        return nil unless entry.status == 'queued'

        conversation = entry.conversation
        return nil unless conversation.open?

        winner = resolve_and_claim_candidate!(entry)
        return nil unless winner

        commit_assignment!(entry, conversation, winner, now)
        winner.user
      end
    end

    def drain_workgroup!(workgroup)
      entries = Omni::QueueEntry.for_account(@account.id).where(workgroup_id: workgroup.id)
                                .queued_by_priority.limit(200).to_a
      entries.count { |entry| assign_next_agent!(entry) }
    end

    def drain_for_agent!(user)
      wg_ids = Omni::WorkgroupMember.joins(:workgroup).where(user_id: user.id)
                                    .where(Omni::Workgroup.table_name => { account_id: @account.id }).pluck(:workgroup_id)
      return 0 if wg_ids.empty?

      Omni::QueueEntry.for_account(@account.id).where(workgroup_id: wg_ids).queued_by_priority.limit(200).to_a
                      .count { |entry| assign_next_agent!(entry) }
    end

    def complete_for_conversation!(conversation)
      freed_id = conversation.assignee_id || conversation.assignee_id_before_last_save
      now = Time.current
      Omni::QueueEntry.for_account(@account.id).where(conversation_id: conversation.id).active.find_each do |entry|
        finalize_queue_entry!(entry, now)
      end
      enqueue_drain_for_agent(freed_id)
    end

    # A queue is non-empty exactly when agents are at their cap, so a drain can
    # try up to 200 entries; it runs in a job, never inside the resolving request.
    def enqueue_drain_for_agent(user_id)
      return unless user_id

      Omni::QueueDrainJob.perform_later(@account.id, nil, agent_id: user_id)
    end

    def sweep_handover_timeouts!(now: Time.current)
      tbl = Omni::QueueEntry.arel_table
      timed_out = Omni::QueueEntry.for_account(@account.id).where(status: 'assigned')
                                  .where(tbl[:handover_deadline_at].not_eq(nil)).where(tbl[:handover_deadline_at].lteq(now))
                                  .includes(:workgroup, conversation: :inbox).order(:handover_deadline_at, :id).to_a

      timed_out.count do |entry|
        open = Omni::WorkingHours.open_at?(now, account: @account, inbox: entry.conversation&.inbox, workgroup: entry.workgroup)
        open ? handle_handover_timeout!(entry, now) : false
      end
    end

    private

    def matching_rule_for(conversation)
      Omni::RoutingRule
        .for_account(@account.id)
        .where(inbox_id: conversation.inbox_id)
        .enabled_rules
        .includes(:workgroup)
        .find { |rule| rule.matches_conversation?(conversation) }
    end

    def enqueue_conversation!(conversation:, workgroup:, rule:, priority:, skills:)
      existing = Omni::QueueEntry.for_account(@account.id).where(conversation_id: conversation.id).active.first
      return existing if existing

      now = Time.current
      assign_team_if_needed!(conversation, workgroup)
      entry = Omni::QueueEntry.create!(
        account: @account,
        conversation: conversation,
        workgroup: workgroup,
        routing_rule: rule,
        status: 'queued',
        priority: priority,
        required_skills: Array(skills).map { |s| s.to_s.strip.downcase }.reject(&:blank?).uniq,
        enqueued_at: now,
        operational_at_enqueue: Omni::WorkingHours.open_at?(now, account: @account, inbox: conversation.inbox, workgroup: workgroup)
      )
      record_routed_event!(conversation, workgroup, entry, priority)
      broadcast_queue_event('queue.enqueued', entry)
      entry
    end

    def assign_team_if_needed!(conversation, workgroup)
      return unless workgroup.chatwoot_team_id && conversation.team_id != workgroup.chatwoot_team_id

      conversation.update!(team_id: workgroup.chatwoot_team_id)
    end

    def commit_assignment!(entry, conversation, member, now)
      timeout = entry.workgroup.handover_timeout_sec
      Omni::InboxMembershipSync.new(account: @account).ensure_member!(
        inbox_id: conversation.inbox_id, user_id: member.user_id
      )
      conversation.update!(assignee_id: member.user_id, team_id: entry.workgroup.chatwoot_team_id)
      entry.update!(
        status: 'assigned',
        assigned_user_id: member.user_id,
        assigned_at: now,
        handover_deadline_at: timeout.positive? ? now + timeout.seconds : nil
      )
      member.update!(last_assigned_at: now)
      record_assigned_event!(conversation, member, entry, now)
      broadcast_queue_event('queue.assigned', entry)
    end

    def handle_handover_timeout!(entry, now)
      conversation = entry.conversation
      unless conversation.open?
        finalize_queue_entry!(entry, now)
        return false
      end

      if agent_already_replied?(conversation, entry)
        entry.update!(handover_deadline_at: nil)
        return false
      end

      requeue_timed_out_entry!(entry, conversation)
      assign_next_agent!(entry, now: now)
      true
    end

    # Only a public reply from the assigned agent counts: a private note never
    # reaches the customer, and a bot can share the agent's numeric id.
    def agent_already_replied?(conversation, entry)
      return false unless entry.assigned_user_id && entry.assigned_at

      tbl = ::Message.arel_table
      conversation.messages
                  .where(message_type: :outgoing, private: false, sender_type: 'User', sender_id: entry.assigned_user_id)
                  .where(tbl[:created_at].gteq(entry.assigned_at))
                  .exists?
    end

    def requeue_timed_out_entry!(entry, conversation)
      missed_user_id = entry.assigned_user_id
      missed_user = missed_user_id ? ::User.find_by(id: missed_user_id) : nil
      excluded = (entry.excluded_ids + [missed_user_id].compact).uniq
      conversation.update!(assignee_id: nil)
      entry.update!(
        status: 'queued',
        assigned_user_id: nil,
        assigned_at: nil,
        handover_deadline_at: nil,
        handover_count: entry.handover_count + 1,
        excluded_user_ids: excluded
      )
      record_handover_timeout_event!(conversation, missed_user, missed_user_id, entry)
      broadcast_queue_event('queue.handover_timeout', entry)
    end
  end
end
