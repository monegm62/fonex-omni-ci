# frozen_string_literal: true

module Omni
  module Reports
    class TextSearchService
      include TextSearchQueries
      include FilterClauses

      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100

      # Exact expression matching idx_omni_messages_fts_ar_en so PostgreSQL uses Bitmap Index Scan.
      INDEX_TSVECTOR_SQL = <<~SQL.squish
        (
          to_tsvector('simple', analytics.normalize_arabic_text(coalesce(m.content, ''))) ||
          to_tsvector('english', coalesce(m.content, ''))
        )
      SQL

      def initialize(scope:, request: nil)
        @scope = scope
        @request = request
      end

      def call(params = {}, export_limit: nil)
        query_text = params[:q].to_s.strip
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        include_private = ActiveModel::Type::Boolean.new.cast(params[:include_private]) == true
        page = export_limit ? 1 : [params[:page].to_i, 1].max
        per_page = export_limit || resolve_per_page(params[:per_page])

        if query_text.blank? && params[:session_id].blank?
          return empty_result(from_date, to_date, include_private, page, per_page, export_limit)
        end

        where_sql, binds = build_filters(query_text, start_utc, end_utc, include_private, params)
        summary = fetch_summary(where_sql, binds)
        total = summary['total_matches'].to_i
        results = fetch_results(query_text, where_sql, binds, page: page, per_page: per_page)
        record_search_audit!(query_text, params, include_private, total)
        return { rows: results, total: total } if export_limit

        build_response(
          query_text: query_text, from_date: from_date, to_date: to_date, include_private: include_private,
          summary: summary, where_sql: where_sql, binds: binds, results: results, page: page, per_page: per_page
        )
      end

      # Exposed so phase6_load_spec can EXPLAIN the exact sanitized SQL executed by this service (🟠 11).
      def build_results_sql(params = {})
        query_text = params[:q].to_s.strip
        start_utc, end_utc, = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        include_private = ActiveModel::Type::Boolean.new.cast(params[:include_private]) == true
        where_sql, binds = build_filters(query_text, start_utc, end_utc, include_private, params)
        ActiveRecord::Base.sanitize_sql_array([results_sql_template(where_sql), *binds, DEFAULT_PER_PAGE, 0, query_text, query_text])
      end

      private

      def resolve_per_page(raw)
        raw.to_i.between?(1, MAX_PER_PAGE) ? raw.to_i : DEFAULT_PER_PAGE
      end

      def empty_result(from_date, to_date, include_private, page, per_page, export_limit)
        return { rows: [], total: 0 } if export_limit

        {
          query: '', from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone,
          include_private: include_private, kpis: { total_matches: 0, distinct_conversations: 0 },
          trend: [], results: [], pagination: { page: page, per_page: per_page, total: 0, total_pages: 1 }
        }
      end

      def build_response(ctx)
        total = ctx[:summary]['total_matches'].to_i
        per_page = ctx[:per_page]
        {
          query: ctx[:query_text], from: ctx[:from_date].iso8601, to: ctx[:to_date].iso8601, timezone: @scope.timezone,
          include_private: ctx[:include_private],
          kpis: { total_matches: total, distinct_conversations: ctx[:summary]['distinct_conversations'].to_i },
          trend: fetch_trend(ctx[:where_sql], ctx[:binds]), results: ctx[:results],
          pagination: { page: ctx[:page], per_page: per_page, total: total, total_pages: total.zero? ? 1 : (total.to_f / per_page).ceil }
        }
      end

      def fetch_summary(where_sql, binds)
        @scope.exec_query(<<~SQL, binds).first || {}
          SELECT COUNT(*) AS total_matches, COUNT(DISTINCT m.conversation_id) AS distinct_conversations
          #{from_joins_sql}
          WHERE #{where_sql}
        SQL
      end

      def build_filters(query_text, start_utc, end_utc, include_private, params)
        clauses = [
          'm.account_id = ?', 'm.content IS NOT NULL', "m.content <> ''",
          'm.message_type IN (0, 1)', 'm.created_at >= ?', 'm.created_at < ?'
        ]
        binds = [@scope.account.id, start_utc, end_utc]
        if query_text.present?
          clauses << "#{INDEX_TSVECTOR_SQL} @@ (plainto_tsquery('simple', analytics.normalize_arabic_text(?)) " \
                     "|| plainto_tsquery('english', ?))"
          binds << query_text << query_text
        end
        clauses << 'm.private = FALSE' unless include_private
        @scope.append_workgroup_scope(clauses, binds, WorkgroupSql::ID_SQL, requested_wg_id: params[:workgroup_id])
        append_optional_filters(clauses, binds, params)
        [clauses.join(' AND '), binds]
      end

      def append_optional_filters(clauses, binds, params)
        @scope.append_agent_scope(clauses, binds, 'c.assignee_id', requested_agent_id: params[:agent_id]) if params[:agent_id].present?
        append_id_filter(clauses, binds, 'm.inbox_id', params[:channel_id])
        append_text_filter(clauses, binds, 'i.channel_type', params[:platform])
        clauses << 'm.message_type = 0' if params[:message_type].to_s == 'incoming'
        clauses << 'm.message_type = 1' if params[:message_type].to_s == 'outgoing'
        append_id_filter(clauses, binds, 'c.display_id', params[:session_id])
      end

      def fetch_results(query_text, where_sql, binds, page:, per_page:)
        rows = @scope.exec_query(results_sql_template(where_sql), [*binds, per_page, (page - 1) * per_page, query_text, query_text])
        rows.map { |row| serialize_row(row) }
      end

      def fetch_trend(where_sql, binds)
        rows = @scope.exec_query(<<~SQL, [@scope.timezone, *binds])
          SELECT date_trunc('day', (m.created_at AT TIME ZONE 'UTC') AT TIME ZONE ?)::date AS bucket, COUNT(*) AS matches
          #{from_joins_sql}
          WHERE #{where_sql}
          GROUP BY 1 ORDER BY 1 ASC
        SQL
        rows.map { |row| { bucket: row['bucket'].to_s, matches: row['matches'].to_i } }
      end

      def record_search_audit!(query_text, params, include_private, result_count)
        Omni::AuditLog.record!(
          action: 'report.text_search', actor_user_id: @scope.user.id, account_id: @scope.account.id,
          target_type: 'Report::TextSearch',
          metadata: {
            query: query_text.truncate(200), from: params[:from], to: params[:to],
            workgroup_id: params[:workgroup_id], channel_id: params[:channel_id],
            agent_id: params[:agent_id], include_private: include_private, result_count: result_count
          }.compact,
          request: @request
        )
      end
    end
  end
end
