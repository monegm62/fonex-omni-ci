# frozen_string_literal: true

module Omni
  module Reports
    # Row serializers for the Live/Historical detail tables (work order
    # R7 B10): one shape for conversation rows and event rows, including
    # the routing-path / assign-count / misses / snooze / CSAT cells.
    module ReportRowSerializers
      private

      def serialize_detail_cells(row)
        {
          routing_path_agents: row['routing_path_agents'], assign_count: row['assign_count'].to_i,
          missed_routing_path_agents: row['missed_routing_path_agents'],
          misses_count: row['misses_count'].to_i,
          snooze_sec: row['snooze_sec'].to_f.round(1),
          csat_score: row['csat_score']&.to_i
        }
      end

      def serialize_conv_row(row)
        assigned_at = row['latest_assigned_at']
        first_reply_at = row['first_reply_created_at']
        agent_frt = (first_reply_at - assigned_at).to_f.round(1) if assigned_at && first_reply_at &&
                                                                    first_reply_at >= assigned_at
        {
          conversation_id: row['conversation_id'].to_i, session_id: row['display_id'].to_i,
          contact_name: row['contact_name'], channel_name: row['channel_name'], platform: row['platform'],
          workgroup_name: row['workgroup_name'], agent_name: row['agent_name'], status: row['status'],
          queue_status: row['latest_queue_status'], is_abandoned: row['is_abandoned'] == true,
          first_response_sec: row['first_response_sec']&.to_f&.round(1),
          resolution_time_sec: row['resolution_time_sec']&.to_f&.round(1),
          handle_time_sec: row['handle_time_sec']&.to_f&.round(1), created_at: row['created_at'],
          enqueued_at: row['latest_enqueued_at'], assigned_at: assigned_at,
          resolved_at: row['resolved_at'], wait_sec: row['wait_sec']&.to_f&.round(1),
          agent_frt_sec: agent_frt, wh_queued: row['wh_queued'] == true
        }.merge(serialize_detail_cells(row))
      end

      def serialize_event_row(row)
        {
          id: row['id'].to_i, conversation_id: row['conversation_id'].to_i, session_id: row['display_id'].to_i,
          contact_name: row['contact_name'], channel_name: row['channel_name'], platform: row['platform'],
          workgroup_name: row['workgroup_name'], agent_name: row['actor_name'], event_type: row['event_type'],
          summary: row['summary'], occurred_at: row['occurred_at']
        }.merge(serialize_detail_cells(row))
      end
    end
  end
end
