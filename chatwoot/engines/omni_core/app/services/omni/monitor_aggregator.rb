# frozen_string_literal: true

module Omni
  # Pure-Arel Realtime Monitor aggregator with Redis snapshot caching (🟠 1–4, 🟡 6, 🟡 10).
  # Splits live (status IN 0,2,3) and resolved-today (status=1 AND status_changed_at>=day_start)
  # queries so 200k+ historical resolved rows are skipped via idx_omni_conv_acct_status_changed_at.
  class MonitorAggregator
    P = Omni::MonitorStatusPredicates

    def initialize(account:, user: nil, role: 'admin', now: Time.current)
      @account = account
      @user = user
      @role = role.to_s
      @now = now
      @day_start = P.workspace_day_start(@account, now: @now)
      @visibility = @user ? Omni::WorkgroupVisibilityScope.new(account: @account, user: @user, role: @role) : nil
    end

    def overview(media_kind: nil)
      if use_unscoped_cache?(media_kind: media_kind)
        snap, cached = fetch_or_compute_cached_snapshot
        return { overview: snap[:overview], meta: build_overview_meta(computed_at: snap[:computed_at], cached: cached) }
      end

      { overview: compute_overview_counts(media_kind: media_kind),
        meta: build_overview_meta(computed_at: @now.iso8601, cached: false) }
    end

    def workgroups(query: nil, media_kind: nil, sort_by: 'name', sort_dir: 'asc')
      rows, ts = if use_unscoped_cache?(media_kind: media_kind)
                   snap, = fetch_or_compute_cached_snapshot
                   [snap[:workgroups], snap[:computed_at]]
                 else
                   [compute_workgroup_rows(media_kind: media_kind), @now.iso8601]
                 end
      sorted = row_builder.filter_and_sort_workgroups(rows, query: query, sort_by: sort_by, sort_dir: sort_dir)
      { workgroups: sorted, meta: list_meta(sorted.size, ts) }
    end

    def members(query: nil, media_kind: nil, workgroup_id: nil, sort_by: 'name', sort_dir: 'asc')
      rows, ts = if use_unscoped_cache?(media_kind: media_kind) && workgroup_id.blank?
                   snap, = fetch_or_compute_cached_snapshot
                   [snap[:members], snap[:computed_at]]
                 else
                   [compute_member_rows(media_kind: media_kind), @now.iso8601]
                 end
      sorted = row_builder.filter_and_sort_members(rows, query: query, workgroup_id: workgroup_id, sort_by: sort_by, sort_dir: sort_dir)
      { members: sorted, meta: list_meta(sorted.size, ts) }
    end

    # The kept one while nothing changed since.
    def current_snapshot = fetch_or_compute_cached_snapshot.first

    def build_unscoped_snapshot
      { computed_at: @now.iso8601, overview: compute_overview_counts,
        workgroups: compute_workgroup_rows, members: compute_member_rows }
    end

    # Exposed for EXPLAIN (ANALYZE, BUFFERS) verification in specs (🟠 4).
    def resolved_today_relation(media_kind: nil)
      apply_media_filter(::Conversation.where(account_id: @account.id).where(P.resolved_today_predicate(@day_start)), media_kind)
    end

    def live_conversations_relation(media_kind: nil)
      apply_media_filter(::Conversation.where(account_id: @account.id, status: P::LIVE_CHATWOOT_STATUSES), media_kind)
    end

    private

    def restricted?
      @visibility&.restricted? == true
    end

    def use_unscoped_cache?(media_kind:)
      !restricted? && media_kind.blank?
    end

    def fetch_or_compute_cached_snapshot
      cached = Omni::MonitorSnapshotPublisher.read_cached_snapshot(@account.id)
      return [cached, true] if cached.present?

      ver = Omni::MonitorSnapshotPublisher.current_version(@account.id)
      snap = build_unscoped_snapshot
      Omni::MonitorSnapshotPublisher.write_snapshot_if_current!(
        account_id: @account.id, expected_version: ver, snapshot: snap
      )
      [snap, false]
    end

    def compute_overview_counts(media_kind: nil)
      live_rel = scoped_attributed(live_conversations_relation(media_kind: media_kind))
      live_row = live_rel.unscope(:select, :order).pick(*P.overview_live_projections) || [0, 0, 0, 0, 0]
      resolved_rel = resolved_today_relation(media_kind: media_kind)
      resolved_count = (restricted? ? scoped_attributed(resolved_rel) : resolved_rel).count
      counts = {
        with_operator: live_row[0].to_i, queued: live_row[1].to_i, pending: live_row[2].to_i,
        active: live_row[3].to_i, snoozed: live_row[4].to_i, resolved: resolved_count.to_i
      }
      counts.merge(all: counts.values.sum).merge(late_count(media_kind))
    end

    # Conversations past an SLA due time now; only while the switch is On.
    def late_count(media_kind)
      return {} unless Omni::Sla.enabled?(@account.id)

      late = Omni::SlaConversation.where(account_id: @account.id).late(@now)
      late = late.where(conversation_id: scoped_attributed(::Conversation.where(account_id: @account.id)).select(:id)) if restricted?
      if media_kind.present?
        late = late.where(conversation_id: apply_media_filter(::Conversation.where(account_id: @account.id), media_kind).select(:id))
      end
      { late: late.count }
    end

    def compute_workgroup_rows(media_kind: nil)
      live_stats = group_live_stats_by_workgroup(media_kind: media_kind)
      wg_id = P.effective_workgroup_id_node
      raw_resolved = scoped_attributed(resolved_today_relation(media_kind: media_kind))
                     .group(wg_id).pluck(wg_id, P.conv_table[:id].count)
      resolved_stats = raw_resolved.each_with_object({}) { |(k, v), h| h[k.to_i] = v.to_i if k.present? }
      row_builder.build_workgroup_rows(live_stats: live_stats, resolved_stats: resolved_stats)
    end

    def compute_member_rows(media_kind: nil)
      base = scoped_attributed(live_conversations_relation(media_kind: media_kind)).where.not(assignee_id: nil)
      rel, handle_expr = P.join_latest_assign_events(base, @account.id)
      assignee_col = P.conv_table[:assignee_id]
      rows = rel.group(assignee_col).pluck(assignee_col, *member_stat_projections(handle_expr))
      stats_by_uid = rows.to_h { |r| [r[0].to_i, { pending: r[1].to_i, active: r[2].to_i, oldest_handle: r[3], oldest_wait: r[4] }] }
      row_builder.build_member_rows(stats_by_uid: stats_by_uid)
    end

    def group_live_stats_by_workgroup(media_kind: nil)
      base = scoped_attributed(live_conversations_relation(media_kind: media_kind))
      rel, handle_expr = P.join_latest_assign_events(base, @account.id)
      wg_id = P.effective_workgroup_id_node
      rows = rel.group(wg_id).pluck(wg_id, *P.overview_live_projections, *workgroup_duration_projections(handle_expr))
      rows.each_with_object({}) do |r, h|
        next if r[0].nil?

        h[r[0].to_i] = { with_operator: r[1].to_i, queued: r[2].to_i, pending: r[3].to_i,
                         active: r[4].to_i, snoozed: r[5].to_i, oldest_handle: r[6], oldest_wait: r[7] }
      end
    end

    def member_stat_projections(handle_expr)
      open_cond = P.conv_table[:status].eq(::Conversation.statuses[:open])
      [
        P.count_where(P.pending_predicate), P.count_where(P.active_predicate),
        P.min_when(open_cond, handle_expr),
        P.min_when(open_cond.and(P.conv_table[:waiting_since].not_eq(nil)), P.conv_table[:waiting_since])
      ]
    end

    def workgroup_duration_projections(handle_expr)
      open_cond = P.conv_table[:status].eq(::Conversation.statuses[:open])
      [
        P.min_when(open_cond.and(P.conv_table[:assignee_id].not_eq(nil)), handle_expr),
        P.min_when(open_cond.and(P.conv_table[:waiting_since].not_eq(nil)), P.conv_table[:waiting_since])
      ]
    end

    def scoped_attributed(rel)
      joined = P.with_attribution_joins(rel)
      restricted? ? joined.where(P.visible_predicate(@visibility, @user)) : joined
    end

    def apply_media_filter(rel, media_kind)
      return rel if media_kind.blank?

      inbox_ids = Omni::ChannelConfig.for_account(@account.id).where(channel_kind: media_kind.to_s).select(:inbox_id)
      rel.where(inbox_id: inbox_ids)
    end

    def row_builder
      @row_builder ||= Omni::MonitorRowBuilder.new(account: @account, visibility: @visibility, now: @now)
    end

    def build_overview_meta(computed_at:, cached:)
      { computed_at: computed_at, day_start_at: @day_start.iso8601,
        timezone: P.workspace_timezone(@account).name, cached: cached,
        filtered_by_assigned: restricted?, cadence: Omni::SweeperTelemetry.snapshot }
    end

    def list_meta(total, computed_at)
      { total: total, computed_at: computed_at, filtered_by_assigned: restricted? }
    end
  end
end
