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

      # What every breakdown counts (name => condition) and averages (name =>
      # column, condition), with the operational split (see OperationalWindow).
      # One list for Live's single pass and Historical's two.
      def count_conditions
        { total: nil, routed: 'b.is_routed', handled: 'b.is_handled_by_agent', resolved: 'b.status = 1',
          abandoned: 'b.is_abandoned', operational_routed: operational_sql }
      end

      def average_sources
        { wait: ['b.wait_sec'], operational_wait: ['b.wait_sec', operational_sql], frt: ['b.first_response_sec'],
          resolution: ['b.resolution_time_sec'], handle_time: ['b.handle_time_sec'] }
      end

      def filter_sql(condition)
        condition ? " FILTER (WHERE #{condition})" : ''
      end

      # The aggregate columns every breakdown grouping set selects.
      def aggregate_columns_sql
        counts = count_conditions.map { |name, condition| "COUNT(*)#{filter_sql(condition)} AS #{name}" }
        averages = average_sources.map do |name, (column, condition)|
          "ROUND(AVG(#{column})#{filter_sql(condition)}::numeric, 1) AS avg_#{name}_sec"
        end
        (counts + averages).join(",\n")
      end
    end
  end
end
