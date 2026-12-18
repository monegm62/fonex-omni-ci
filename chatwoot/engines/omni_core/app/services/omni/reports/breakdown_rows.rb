# frozen_string_literal: true

module Omni
  module Reports
    # Shared serialization of the grouping-sets breakdown rows (work order
    # R7 B9): Live and Historical return the same per-queue / per-channel /
    # per-platform / per-agent / per-day-hour row shape, so it is defined
    # once here instead of once per aggregates class.
    module BreakdownRows
      private

      def inbox_names
        ::Inbox.where(account_id: @scope.account.id).pluck(:id, :name).to_h
      end

      def workgroup_names
        Omni::Workgroup.where(account_id: @scope.account.id).pluck(:id, :name).to_h
      end

      def agent_names(rows)
        ::User.where(id: rows.filter_map { |row| row['agent']&.to_i }).pluck(:id, :name).to_h
      end

      # Largest total first; equal totals by name, then id, so the order does
      # not depend on the order PostgreSQL's hash aggregate returns groups in
      # (it differs between passes with different grouping sets).
      def serialize_breakdown(rows, id_key, names)
        sort_breakdown(rows.map do |row|
          serialize_breakdown_row(row, row[id_key]&.to_i, names[row[id_key]&.to_i] || 'Unassigned')
        end).first(50)
      end

      def serialize_platforms(rows)
        sort_breakdown(rows.map { |row| serialize_breakdown_row(row, nil, row['platform'] || 'Unknown') })
      end

      def sort_breakdown(serialized)
        serialized.sort_by { |row| [-row[:total], row[:name].to_s, row[:id].to_i] }
      end

      def serialize_breakdown_row(row, entity_id, name)
        total = row['total'].to_i
        resolved = row['resolved'].to_i
        { id: entity_id, name: name, total: total, routed: row['routed'].to_i,
          handled: row['handled'].to_i, abandoned: row['abandoned'].to_i, resolved: resolved,
          resolution_rate_pct: total.positive? ? ((resolved.to_f / total) * 100.0).round(1) : 0.0,
          avg_wait_sec: row['avg_wait_sec'].to_f,
          avg_operational_wait_sec: row['avg_operational_wait_sec'].to_f,
          avg_first_response_sec: row['avg_frt_sec'].to_f,
          avg_resolution_sec: row['avg_resolution_sec'].to_f,
          avg_handle_time_sec: row['avg_handle_time_sec'].to_f }
      end

      def serialize_day_hours(rows)
        by_hour = rows.each_with_object({}) { |row, h| h[row['hour'].to_i] = row }
        (0..23).map do |hour|
          row = by_hour[hour] || {}
          { hour: hour, total: row['total'].to_i, routed: row['routed'].to_i,
            resolved: row['resolved'].to_i, abandoned: row['abandoned'].to_i,
            avg_wait_sec: row['avg_wait_sec'].to_f, avg_operational_wait_sec: row['avg_operational_wait_sec'].to_f,
            avg_first_response_sec: row['avg_frt_sec'].to_f, avg_handle_time_sec: row['avg_handle_time_sec'].to_f }
        end
      end

      # The aggregate columns every breakdown grouping set selects, with
      # the operational split (see OperationalWindow).
      def aggregate_columns_sql
        <<~SQL.chomp
          COUNT(*) AS total, COUNT(*) FILTER (WHERE b.is_routed) AS routed,
          COUNT(*) FILTER (WHERE b.is_handled_by_agent) AS handled,
          COUNT(*) FILTER (WHERE b.status = 1) AS resolved,
          COUNT(*) FILTER (WHERE b.is_abandoned) AS abandoned,
          COUNT(*) FILTER (WHERE #{operational_sql}) AS operational_routed,
          ROUND(AVG(b.wait_sec)::numeric, 1) AS avg_wait_sec,
          ROUND(AVG(b.wait_sec) FILTER (WHERE #{operational_sql})::numeric, 1) AS avg_operational_wait_sec,
          ROUND(AVG(b.first_response_sec)::numeric, 1) AS avg_frt_sec,
          ROUND(AVG(b.resolution_time_sec)::numeric, 1) AS avg_resolution_sec,
          ROUND(AVG(b.handle_time_sec)::numeric, 1) AS avg_handle_time_sec
        SQL
      end
    end
  end
end
