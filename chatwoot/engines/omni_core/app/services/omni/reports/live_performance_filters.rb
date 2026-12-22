# frozen_string_literal: true

module Omni
  module Reports
    # Live KPI assembly. The filter/detail-row machinery that used to live
    # here moved to ReportDetailRows in B10 so Historical detail tables
    # (B12) share the exact same queries and row shape.
    module LivePerformanceFilters
      private

      def merge_event_kpis(row, ev_counts)
        {
          total_conversations: row['total'].to_i,
          routed_conversations: row['routed'].to_i,
          operational_routed_conversations: row['operational_routed'].to_i,
          handled_conversations: row['handled'].to_i,
          abandoned_conversations: row['abandoned'].to_i,
          misses_count: ev_counts[:misses], misses_impacted_count: ev_counts[:misses_impacted],
          transfers_count: ev_counts[:transfers],
          manual_joined_count: ev_counts[:manual_joined],
          avg_first_response_sec: row['avg_frt_sec']&.to_f,
          avg_resolution_sec: row['avg_resolution_sec']&.to_f,
          avg_handle_time_sec: row['avg_handle_time_sec']&.to_f, avg_wait_sec: row['avg_wait_sec']&.to_f,
          avg_operational_wait_sec: row['avg_operational_wait_sec']&.to_f
        }
      end
    end
  end
end
