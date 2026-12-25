# frozen_string_literal: true

module Omni
  module Reports
    class AgentsActivityService
      def initialize(scope:)
        @scope = scope
      end

      def call(params = {})
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 7)
        agent_ids = @scope.scoped_agent_ids(params)
        return empty_activity(from_date, to_date) if agent_ids.empty?

        agents = fetch_agent_durations(agent_ids, start_utc, end_utc)
        transitions = fetch_transitions(agent_ids, start_utc, end_utc)
        {
          from: from_date.iso8601,
          to: to_date.iso8601,
          timezone: @scope.timezone,
          kpis: build_kpis(agents),
          agents: agents,
          transitions: transitions
        }
      end

      private

      # Clip each overlapping interval to [start_utc, end_utc] so logs starting before `from`
      # or open logs do not inflate the window totals (🟠 8).
      def fetch_agent_durations(agent_ids, start_utc, end_utc)
        clip_expr = 'GREATEST(0, EXTRACT(EPOCH FROM (LEAST(COALESCE(f.ended_at, NOW()), ?) - GREATEST(f.started_at, ?)))::integer)'
        binds = [end_utc, start_utc, end_utc, start_utc, end_utc, start_utc, end_utc, start_utc,
                 @scope.account.id, agent_ids, end_utc, start_utc]
        rows = @scope.exec_query(<<~SQL, binds)
          SELECT
            f.user_id, f.agent_name, f.agent_email,
            COALESCE(SUM(#{clip_expr}) FILTER (WHERE f.state = 'ready'), 0) AS ready_sec,
            COALESCE(SUM(#{clip_expr}) FILTER (WHERE f.state = 'not_ready'), 0) AS not_ready_sec,
            COALESCE(SUM(#{clip_expr}) FILTER (WHERE f.state = 'offline'), 0) AS offline_sec,
            COALESCE(SUM(#{clip_expr}) FILTER (WHERE f.state = 'disconnected'), 0) AS disconnected_sec,
            COUNT(*) AS transitions_count
          FROM analytics.agent_state_fact f
          WHERE f.account_id = ? AND f.user_id IN (?) AND f.started_at < ? AND (f.ended_at IS NULL OR f.ended_at > ?)
          GROUP BY f.user_id, f.agent_name, f.agent_email
          ORDER BY ready_sec DESC, f.agent_name ASC
        SQL
        rows.map { |row| serialize_agent_row(row) }
      end

      def serialize_agent_row(row)
        {
          user_id: row['user_id'].to_i, name: row['agent_name'], email: row['agent_email'],
          ready_sec: row['ready_sec'].to_i, not_ready_sec: row['not_ready_sec'].to_i,
          offline_sec: row['offline_sec'].to_i, disconnected_sec: row['disconnected_sec'].to_i,
          transitions_count: row['transitions_count'].to_i
        }
      end

      def fetch_transitions(agent_ids, start_utc, end_utc)
        clip_expr = 'GREATEST(0, EXTRACT(EPOCH FROM (LEAST(COALESCE(f.ended_at, NOW()), ?) - GREATEST(f.started_at, ?)))::integer)'
        rows = @scope.exec_query(<<~SQL, [end_utc, start_utc, @scope.account.id, agent_ids, end_utc, start_utc])
          SELECT
            f.state_log_id, f.user_id, f.agent_name, f.previous_state, f.state,
            f.reason_name, f.source, f.started_at, f.ended_at, #{clip_expr} AS clipped_duration_sec
          FROM analytics.agent_state_fact f
          WHERE f.account_id = ? AND f.user_id IN (?) AND f.started_at < ? AND (f.ended_at IS NULL OR f.ended_at > ?)
          ORDER BY f.started_at DESC, f.state_log_id DESC
          LIMIT 100
        SQL
        rows.map { |row| serialize_transition_row(row) }
      end

      def serialize_transition_row(row)
        {
          id: row['state_log_id'].to_i, user_id: row['user_id'].to_i, agent_name: row['agent_name'],
          previous_state: row['previous_state'], state: row['state'], reason_name: row['reason_name'],
          source: row['source'], started_at: row['started_at'], ended_at: row['ended_at'],
          duration_sec: row['clipped_duration_sec'].to_i
        }
      end

      def build_kpis(agents)
        {
          active_agents: agents.size,
          total_ready_min: (agents.sum { |a| a[:ready_sec] } / 60.0).round(1),
          total_not_ready_min: (agents.sum { |a| a[:not_ready_sec] } / 60.0).round(1),
          total_transitions: agents.sum { |a| a[:transitions_count] }
        }
      end

      def empty_activity(from_date, to_date)
        {
          from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone,
          kpis: { active_agents: 0, total_ready_min: 0.0, total_not_ready_min: 0.0, total_transitions: 0 },
          agents: [], transitions: []
        }
      end
    end
  end
end
