# frozen_string_literal: true

module Omni
  module Reports
    # Shared WHERE-clause builders for the reference dashboard filters
    # (work order R7 B1; conversation/event filter assembly added in B10).
    # Each helper appends nothing when the parameter is blank, so
    # services can call them unconditionally in filter order. Select
    # filters accept a comma-separated list (the C1 filter pills are
    # multi-select); a single value keeps the exact-match clause.
    module FilterClauses
      private

      def append_text_filter(clauses, binds, column_sql, raw)
        values = split_filter_values(raw)
        return if values.empty?

        if values.one?
          clauses << "#{column_sql} = ?"
          binds << values.first
        else
          clauses << "#{column_sql} IN (?)"
          binds << values
        end
      end

      def append_id_filter(clauses, binds, column_sql, raw)
        values = split_filter_values(raw).map(&:to_i)
        return if values.empty?

        if values.one?
          clauses << "#{column_sql} = ?"
          binds << values.first
        else
          clauses << "#{column_sql} IN (?)"
          binds << values
        end
      end

      # Day Hour is the local hour of the timestamp in the workspace
      # timezone. The C1 pill sends a "between" range ("9-17"); a single
      # hour keeps the exact-match clause.
      def append_day_hour_filter(clauses, binds, time_sql, raw)
        return if raw.blank?

        hour_sql = "EXTRACT(HOUR FROM ((#{time_sql} AT TIME ZONE 'UTC') AT TIME ZONE ?))::integer"
        low, high = raw.to_s.split('-', 2).map { |part| part.to_i.clamp(0, 23) }
        if high.nil? || high == low
          clauses << "#{hour_sql} = ?"
          binds << @scope.timezone
          binds << low
        else
          low, high = [low, high].minmax
          clauses << "#{hour_sql} BETWEEN ? AND ?"
          binds << @scope.timezone
          binds << low
          binds << high
        end
      end

      def split_filter_values(raw)
        return [] if raw.blank?
        return raw.map { |value| value.to_s.strip }.reject(&:empty?) if raw.is_a?(Array)

        raw.to_s.split(',').map(&:strip).reject(&:empty?)
      end

      # Free-text values (Dissatisfaction Reason, Root Cause) can contain a
      # comma, so they are never comma-split (work order R8 B3). Several
      # values arrive as repeated params (`key[]=a&key[]=b`) or as a JSON
      # array string; a plain string is one value.
      def append_free_text_filter(clauses, binds, column_sql, raw)
        values = free_text_values(raw)
        return if values.empty?

        if values.one?
          clauses << "#{column_sql} = ?"
          binds << values.first
        else
          clauses << "#{column_sql} IN (?)"
          binds << values
        end
      end

      def free_text_values(raw)
        return [] if raw.blank?

        list = raw.is_a?(Array) ? raw : json_string_array(raw.to_s) || [raw.to_s]
        list.map { |value| value.to_s.strip }.reject(&:empty?)
      end

      def json_string_array(text)
        return nil unless text.start_with?('[')

        parsed = JSON.parse(text)
        parsed.is_a?(Array) ? parsed : nil
      rescue JSON::ParserError
        nil
      end

      # Extra predicates on public.conversations (alias `c`, inboxes `i`).
      def build_conv_clauses(params)
        clauses = []
        binds = []
        @scope.append_agent_scope(clauses, binds, 'c.assignee_id', requested_agent_id: params[:agent_id]) if params[:agent_id].present?
        append_common_filters(clauses, binds, params, time_col: 'c.created_at', inbox_col: 'c.inbox_id',
                                                      platform_col: 'i.channel_type', display_col: 'c.display_id')
        [clauses, binds]
      end

      def append_common_filters(clauses, binds, params, time_col:, inbox_col:, platform_col:, display_col:)
        append_day_hour_filter(clauses, binds, time_col, params[:day_hour])
        append_text_filter(clauses, binds, platform_col, params[:platform])
        append_id_filter(clauses, binds, inbox_col, params[:channel_id])
        append_id_filter(clauses, binds, display_col, params[:session_id])
      end
    end
  end
end
