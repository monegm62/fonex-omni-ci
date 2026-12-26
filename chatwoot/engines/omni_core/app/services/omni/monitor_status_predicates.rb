# frozen_string_literal: true

module Omni
  # Single pure-Arel source of truth for Realtime Monitor status buckets (🟠 2),
  # workgroup attribution (🟠 3), and resolved-today range predicates (🟠 4).
  # Zero raw SQL / Arel.sql strings.
  module MonitorStatusPredicates
    LIVE_CHATWOOT_STATUSES = [0, 2, 3].freeze # open, pending (bot), snoozed
    MONITOR_STATUSES = %w[with_operator queued pending active snoozed resolved].freeze
    ASSIGNMENT_EVENT_TYPES = %w[assigned manual_joined transferred_agent].freeze

    module_function

    def workspace_timezone(account)
      tz_name = Omni::WorkspaceSetting.find_by(account_id: account.id)&.timezone.presence || Omni::WorkingHours.default_timezone
      ActiveSupport::TimeZone[tz_name] || ActiveSupport::TimeZone[Omni::WorkingHours.default_timezone] || ActiveSupport::TimeZone['UTC']
    end

    def workspace_day_start(account, now: Time.current)
      now.in_time_zone(workspace_timezone(account)).beginning_of_day.utc
    end

    def conv_table
      ::Conversation.arel_table
    end

    def qe_table
      Omni::QueueEntry.arel_table
    end

    def wg_table
      Omni::Workgroup.arel_table
    end

    # Canonical workgroup attribution (🟠 3):
    # active queue_entry.workgroup_id, else workgroup matching conversations.team_id, else NULL.
    def effective_workgroup_id_node
      Arel::Nodes::NamedFunction.new('COALESCE', [qe_table[:workgroup_id], wg_table[:id]])
    end

    # What a person limited to their workgroups sees: at least every conversation their Inbox shows,
    # so also one of their team that waits in another queue, and one assigned to them.
    def visible_predicate(visibility, user)
      mine = conv_table[:assignee_id].eq(user.id)
      ids = visibility.visible_workgroup_ids
      ids.empty? ? mine : mine.or(effective_workgroup_id_node.in(ids)).or(wg_table[:id].in(ids))
    end

    def with_attribution_joins(relation)
      c = conv_table
      qe_on = qe_table[:conversation_id].eq(c[:id]).and(qe_table[:status].in(%w[queued assigned]))
      wg_on = wg_table[:account_id].eq(c[:account_id]).and(wg_table[:chatwoot_team_id].eq(c[:team_id]))
      relation.joins(c.join(qe_table, Arel::Nodes::OuterJoin).on(qe_on).join_sources)
              .joins(c.join(wg_table, Arel::Nodes::OuterJoin).on(wg_on).join_sources)
    end

    # 6 mutually exclusive pure-Arel predicates (🟠 2, 🟠 4)
    def with_operator_predicate
      c = conv_table
      st = ::Conversation.statuses
      c[:status].eq(st[:pending]).or(
        c[:status].eq(st[:open]).and(c[:assignee_id].eq(nil)).and(c[:assignee_agent_bot_id].not_eq(nil))
      )
    end

    def queued_predicate
      c = conv_table
      c[:status].eq(::Conversation.statuses[:open]).and(c[:assignee_id].eq(nil)).and(c[:assignee_agent_bot_id].eq(nil))
    end

    # Pending (🟠 2): open + assigned + active queue_entry(status='assigned', handover_deadline_at IS NOT NULL).
    def pending_predicate
      c = conv_table
      c[:status].eq(::Conversation.statuses[:open]).and(c[:assignee_id].not_eq(nil))
                .and(qe_table[:status].eq('assigned')).and(qe_table[:handover_deadline_at].not_eq(nil))
    end

    # Active (🟠 2): every other open + assigned conversation (includes manual joins with no queue entry).
    def active_predicate
      c = conv_table
      not_pending = qe_table[:id].eq(nil).or(qe_table[:status].not_eq('assigned')).or(qe_table[:handover_deadline_at].eq(nil))
      c[:status].eq(::Conversation.statuses[:open]).and(c[:assignee_id].not_eq(nil)).and(not_pending)
    end

    def snoozed_predicate
      conv_table[:status].eq(::Conversation.statuses[:snoozed])
    end

    # Resolved today (🟠 4): no COALESCE — uses idx_omni_conv_acct_status_changed_at range scan.
    def resolved_today_predicate(day_start)
      conv_table[:status].eq(::Conversation.statuses[:resolved]).and(conv_table[:status_changed_at].gteq(day_start))
    end

    def predicate_for_status(status_key, day_start)
      { 'with_operator' => -> { with_operator_predicate }, 'queued' => -> { queued_predicate },
        'pending' => -> { pending_predicate }, 'active' => -> { active_predicate },
        'snoozed' => -> { snoozed_predicate }, 'resolved' => -> { resolved_today_predicate(day_start) } }[status_key.to_s]&.call
    end

    def classify_conversation(conv, active_entry:)
      return 'resolved' if conv.resolved?
      return 'snoozed' if conv.snoozed?
      return 'with_operator' if conv.pending? || (conv.open? && conv.assignee_id.nil? && conv.assignee_agent_bot_id.present?)
      return 'queued' if conv.open? && conv.assignee_id.nil?
      return 'pending' if active_entry&.status == 'assigned' && active_entry.handover_deadline_at.present?

      'active'
    end

    def count_where(predicate)
      Arel::Nodes::Count.new([Arel::Nodes::Case.new.when(predicate).then(1)])
    end

    def min_when(predicate, expr)
      Arel::Nodes::Min.new([Arel::Nodes::Case.new.when(predicate).then(expr)])
    end

    def overview_live_projections
      [count_where(with_operator_predicate), count_where(queued_predicate), count_where(pending_predicate),
       count_where(active_predicate), count_where(snoozed_predicate)]
    end

    # Current-assignment handle-time start: COALESCE(queue_entries.assigned_at, latest_ev, created_at) (🟠 2).
    # Uses a correlated LIMIT 1 subquery backed by idx_omni_conv_events_conv_time (account_id, conversation_id, occurred_at)
    # so 200k+ historical events are never scanned and COALESCE short-circuits when assigned_at is set (🟡 2).
    def join_latest_assign_events(relation, account_id)
      c = conv_table
      ev = Omni::ConversationEvent.arel_table
      cond = ev[:account_id].eq(account_id).and(ev[:conversation_id].eq(c[:id])).and(ev[:event_type].in(ASSIGNMENT_EVENT_TYPES))
      subq = ev.project(ev[:occurred_at]).where(cond).order(ev[:occurred_at].desc).take(1)
      handle_expr = Arel::Nodes::NamedFunction.new(
        'COALESCE', [qe_table[:assigned_at], Arel::Nodes::Grouping.new(subq.ast), c[:created_at]]
      )
      [relation, handle_expr]
    end
  end
end
