# frozen_string_literal: true

module Omni
  # Assembles, filters, and sorts Workgroups [01] and Members [02] monitor rows with zero N+1 queries.
  class MonitorRowBuilder
    WORKGROUP_SORT_KEYS = %w[
      name ready_members with_operator queued pending active snoozed resolved
      longest_handle_sec longest_wait_sec
    ].freeze

    MEMBER_SORT_KEYS = %w[
      name status_duration_sec assigned_groups_count pending active
      longest_handle_sec longest_wait_sec
    ].freeze

    def initialize(account:, visibility: nil, now: Time.current)
      @account = account
      @visibility = visibility
      @now = now
    end

    def build_workgroup_rows(live_stats:, resolved_stats:)
      wgs = visible_workgroups
      member_counts = workgroup_member_readiness_counts(wgs)
      wgs.map do |wg|
        st = live_stats[wg.id] || {}
        mc = member_counts[wg.id] || { ready: 0, total: 0 }
        handle_sec, handle_since = duration_pair(st[:oldest_handle])
        wait_sec, wait_since = duration_pair(st[:oldest_wait])
        {
          id: wg.id, name: wg.name, priority: wg.priority,
          ready_members: mc[:ready], total_members: mc[:total],
          with_operator: st[:with_operator].to_i, queued: st[:queued].to_i,
          pending: st[:pending].to_i, active: st[:active].to_i,
          snoozed: st[:snoozed].to_i, resolved: resolved_stats[wg.id].to_i,
          longest_handle_sec: handle_sec, longest_handle_since: handle_since,
          longest_wait_sec: wait_sec, longest_wait_since: wait_since
        }
      end
    end

    def build_member_rows(stats_by_uid:)
      users, roles = visible_workspace_users
      user_ids = users.map(&:id)
      states_by_uid = Omni::AgentState.for_account(@account.id).where(user_id: user_ids)
                                      .includes(:not_ready_reason).index_by(&:user_id)
      groups_by_uid = member_groups_map(user_ids)
      capacity_by_uid = Omni::AgentCapacity.monitor_capacity_map(account_id: @account.id, user_ids: user_ids)

      users.map do |user|
        serialize_member_row(
          user: user, role: roles[user.id] || 'agent', state: states_by_uid[user.id],
          groups: groups_by_uid[user.id] || [], stats: stats_by_uid[user.id] || {},
          cap: capacity_by_uid[user.id] || {}
        )
      end
    end

    def filter_and_sort_workgroups(rows, query: nil, sort_by: 'name', sort_dir: 'asc')
      filtered = query.present? ? rows.select { |r| r[:name].to_s.downcase.include?(query.to_s.strip.downcase) } : rows
      sort_rows(filtered, key: WORKGROUP_SORT_KEYS.include?(sort_by.to_s) ? sort_by.to_sym : :name, dir: sort_dir)
    end

    def filter_and_sort_members(rows, query: nil, workgroup_id: nil, sort_by: 'name', sort_dir: 'asc')
      filtered = rows
      if query.present?
        needle = query.to_s.strip.downcase
        filtered = filtered.select { |r| r[:name].to_s.downcase.include?(needle) || r[:email].to_s.downcase.include?(needle) }
      end
      if workgroup_id.present?
        wg_id = workgroup_id.to_i
        filtered = filtered.select { |r| Array(r[:assigned_groups]).any? { |g| g[:id].to_i == wg_id } }
      end
      sort_rows(filtered, key: MEMBER_SORT_KEYS.include?(sort_by.to_s) ? sort_by.to_sym : :name, dir: sort_dir)
    end

    private

    def visible_workgroups
      rel = Omni::Workgroup.for_account(@account.id).order(:priority, :name)
      @visibility ? @visibility.scope_workgroups(rel).to_a : rel.to_a
    end

    def workgroup_member_readiness_counts(wgs)
      return {} if wgs.empty?

      collaborator_uids = Omni::WorkspaceMembership.collaborator_users(@account.id).pluck(:id).to_set
      ready_uids = Omni::AgentState.for_account(@account.id).ready.pluck(:user_id).to_set - collaborator_uids
      wg_map = wgs.index_by(&:id)
      counts = Hash.new { |h, k| h[k] = { ready: 0, total: 0 } }
      Omni::WorkgroupMember.where(workgroup_id: wg_map.keys).pluck(:workgroup_id, :user_id, :agent_ready, :routable)
                           .each do |wg_id, uid, ar, routable|
        next if !routable || collaborator_uids.include?(uid)

        counts[wg_id][:total] += 1
        wg = wg_map[wg_id]
        counts[wg_id][:ready] += 1 if ready_uids.include?(uid) && (!wg.allow_agent_readiness? || ar)
      end
      counts
    end

    def visible_workspace_users
      memberships = Omni::WorkspaceMembership.active.where(account_id: @account.id).includes(:user).to_a
      roles = memberships.to_h { |m| [m.user_id, m.role] }
      users = memberships.filter_map(&:user)

      if @visibility&.restricted?
        ids = @visibility.visible_workgroup_ids
        peer_ids = Omni::WorkgroupMember.where(workgroup_id: ids).distinct.pluck(:user_id).to_set
        users = users.select { |u| peer_ids.include?(u.id) }
      end

      [users.sort_by { |u| u.name.to_s.downcase }, roles]
    end

    def member_groups_map(user_ids)
      return {} if user_ids.empty?

      rel = Omni::WorkgroupMember.joins(:workgroup).where(user_id: user_ids)
                                 .where(Omni::Workgroup.table_name => { account_id: @account.id })
                                 .includes(:workgroup)
      # A restricted supervisor must not learn the names of workgroups outside
      # their own through a peer's row (review of phases 4-6, Must fix 3).
      rel = rel.where(workgroup_id: @visibility.visible_workgroup_ids) if @visibility&.restricted?
      rel.each_with_object(Hash.new { |h, k| h[k] = [] }) do |m, h|
        h[m.user_id] << { id: m.workgroup_id, name: m.workgroup.name, agent_ready: m.agent_ready }
      end
    end

    def serialize_member_row(user:, role:, state:, groups:, stats:, cap: {})
      status_sec = state ? [(@now - state.since).to_i, 0].max : 0
      handle_sec, handle_since = duration_pair(stats[:oldest_handle])
      wait_sec, wait_since = duration_pair(stats[:oldest_wait])
      {
        user_id: user.id, name: user.display_name.presence || user.name, email: user.email,
        initials: initials_for(user.name), role: role,
        state: state&.state || 'offline',
        not_ready_reason_id: state&.not_ready_reason_id,
        not_ready_reason_name: state&.not_ready_reason&.name,
        state_since: state&.since&.iso8601, status_duration_sec: status_sec,
        assigned_groups_count: groups.size, assigned_groups: groups,
        pending: stats[:pending].to_i, active: stats[:active].to_i,
        longest_handle_sec: handle_sec, longest_handle_since: handle_since,
        longest_wait_sec: wait_sec, longest_wait_since: wait_since,
        full_capacity: cap[:full_capacity] == true,
        capacity: cap[:capacity],
        active_by_medium: cap[:active_by_medium]
      }
    end

    def duration_pair(oldest_ts)
      return [0, nil] if oldest_ts.blank?

      ts = oldest_ts.is_a?(String) ? Time.zone.parse(oldest_ts) : oldest_ts
      return [0, nil] unless ts

      [[(@now - ts).to_i, 0].max, ts.iso8601]
    end

    def sort_rows(rows, key:, dir:)
      sorted = rows.sort_by do |r|
        val = r[key]
        val.is_a?(String) ? val.downcase : val.to_i
      end
      dir.to_s.downcase == 'desc' ? sorted.reverse : sorted
    end

    def initials_for(name)
      parts = name.to_s.strip.split(/\s+/)
      return 'U' if parts.empty?

      parts.first(2).map { |p| p[0].upcase }.join
    end
  end
end
