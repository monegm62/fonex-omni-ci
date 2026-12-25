# frozen_string_literal: true

module Omni
  module Reports
    class LabelsReportService
      include FilterClauses
      include SalesConversationTotals

      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100

      def initialize(scope:)
        @scope = scope
      end

      # export_limit: the sessions table comes back whole (up to the limit).
      def call(params = {}, export_limit: nil)
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        where_sql, binds = build_filters(start_utc, end_utc, params)
        total_convs = count_scoped_conversations(start_utc, end_utc, params)
        labels = fetch_labels(where_sql, binds, total_convs, start_utc, end_utc)
        labeled_convs = count_labeled_conversations(where_sql, binds)
        page = export_limit ? 1 : [params[:page].to_i, 1].max
        per_page = export_limit || (params[:per_page].to_i.between?(1, MAX_PER_PAGE) ? params[:per_page].to_i : DEFAULT_PER_PAGE)
        sessions, sessions_total = fetch_sessions(where_sql, binds, page: page, per_page: per_page)

        {
          from: from_date.iso8601,
          to: to_date.iso8601,
          timezone: @scope.timezone,
          kpis: build_kpis(labeled_convs, total_convs, labels),
          labels: labels,
          labels_by_platform: fetch_labels_by_platform(where_sql, binds),
          sessions: sessions,
          pagination: {
            page: page, per_page: per_page, total: sessions_total,
            total_pages: sessions_total.zero? ? 1 : (sessions_total.to_f / per_page).ceil
          }
        }
      end

      private

      def fetch_labels(where_sql, binds, total_convs, start_utc, end_utc)
        cte_sql, cte_binds = ConversationMetrics.base_cte(
          account_id: @scope.account.id, start_utc: start_utc, end_utc: end_utc
        )
        rows = @scope.exec_query(<<~SQL, [*cte_binds, *binds])
          #{cte_sql}
          SELECT
            lf.label_slug, lf.label_title, lf.label_color,
            COUNT(DISTINCT lf.conversation_id) AS conversations_count,
            COUNT(DISTINCT lf.conversation_id) FILTER (WHERE lf.conversation_status = 1) AS resolved_count,
            ROUND(AVG(base.resolution_time_sec)::numeric, 1) AS avg_resolution_sec,
            ROUND(AVG(base.handle_time_sec)::numeric, 1) AS avg_handle_time_sec
          FROM analytics.labels_fact lf
          LEFT JOIN base ON base.conversation_id = lf.conversation_id
          WHERE #{where_sql}
          GROUP BY lf.label_slug, lf.label_title, lf.label_color
          ORDER BY conversations_count DESC, lf.label_title ASC
        SQL
        rows.map { |row| serialize_label_row(row, total_convs) }
      end

      def serialize_label_row(row, total_convs)
        cnt = row['conversations_count'].to_i
        res = row['resolved_count'].to_i
        {
          slug: row['label_slug'],
          title: row['label_title'],
          color: row['label_color'],
          conversations_count: cnt,
          pct_of_total: total_convs.positive? ? ((cnt.to_f / total_convs) * 100.0).round(1) : 0.0,
          resolved_pct: cnt.positive? ? ((res.to_f / cnt) * 100.0).round(1) : 0.0,
          avg_resolution_sec: row['avg_resolution_sec'].to_f,
          avg_handle_time_sec: row['avg_handle_time_sec'].to_f
        }
      end

      # Labels Distribution by Platform (work order R7 B5): one row per
      # label/platform pair; the view pivots platforms into series.
      def fetch_labels_by_platform(where_sql, binds)
        rows = @scope.exec_query(<<~SQL, binds)
          SELECT
            lf.label_title, lf.platform,
            COUNT(DISTINCT lf.conversation_id) AS conversations_count
          FROM analytics.labels_fact lf
          WHERE #{where_sql}
          GROUP BY lf.label_title, lf.platform
          ORDER BY conversations_count DESC, lf.label_title ASC
          LIMIT 200
        SQL
        rows.map do |row|
          { title: row['label_title'], platform: row['platform'],
            conversations_count: row['conversations_count'].to_i }
        end
      end

      # Labels per Session Details table (work order R7 B5): one row per
      # label on a conversation, newest conversation first.
      def fetch_sessions(where_sql, binds, page:, per_page:)
        rows = @scope.exec_query(<<~SQL, [*binds, per_page, (page - 1) * per_page])
          SELECT
            lf.tagging_id, lf.conversation_id, lf.display_id, lf.conversation_created_at,
            u.name AS agent_name, lf.workgroup_name, lf.platform, lf.channel_name,
            lf.label_title, COUNT(*) OVER () AS total_count
          FROM analytics.labels_fact lf
          LEFT JOIN public.users u ON u.id = lf.assignee_id
          WHERE #{where_sql}
          ORDER BY lf.conversation_created_at DESC, lf.tagging_id DESC
          LIMIT ? OFFSET ?
        SQL
        total = rows.first ? rows.first['total_count'].to_i : 0
        sessions = rows.map do |row|
          {
            id: row['tagging_id'].to_i, conversation_id: row['conversation_id'].to_i,
            session_id: row['display_id'].to_i, created_at: row['conversation_created_at'],
            agent_name: row['agent_name'], workgroup_name: row['workgroup_name'],
            platform: row['platform'], channel_name: row['channel_name'],
            label: row['label_title']
          }
        end
        [sessions, total]
      end

      def count_labeled_conversations(where_sql, binds)
        sql = "SELECT COUNT(DISTINCT lf.conversation_id) AS cnt FROM analytics.labels_fact lf WHERE #{where_sql}"
        @scope.exec_query(sql, binds).first['cnt'].to_i
      end

      def build_kpis(labeled_convs, total_convs, labels)
        unlabeled = [total_convs - labeled_convs, 0].max
        {
          labeled_conversations: labeled_convs,
          total_conversations: total_convs,
          unique_labels_used: labels.size,
          top_label: labels.first&.dig(:title),
          unlabeled_pct: total_convs.positive? ? ((unlabeled.to_f / total_convs) * 100.0).round(1) : 0.0
        }
      end

      def build_filters(start_utc, end_utc, params)
        clauses = ['lf.account_id = ?', 'lf.conversation_created_at >= ?', 'lf.conversation_created_at < ?']
        binds = [@scope.account.id, start_utc, end_utc]
        @scope.append_workgroup_scope(clauses, binds, 'lf.workgroup_id', requested_wg_id: params[:workgroup_id])
        append_day_hour_filter(clauses, binds, 'lf.conversation_created_at', params[:day_hour])
        append_text_filter(clauses, binds, 'lf.platform', params[:platform])
        append_id_filter(clauses, binds, 'lf.inbox_id', params[:channel_id])
        @scope.append_agent_scope(clauses, binds, 'lf.assignee_id', requested_agent_id: params[:agent_id]) if params[:agent_id].present?
        append_id_filter(clauses, binds, 'lf.display_id', params[:session_id])
        append_text_filter(clauses, binds, 'lf.label_slug', params[:label])
        [clauses.join(' AND '), binds]
      end
    end
  end
end
