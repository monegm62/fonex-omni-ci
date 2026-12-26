# frozen_string_literal: true

module Omni
  module Reports
    class CsatService
      include FilterClauses

      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100
      TABS = %w[overall agents].freeze

      def initialize(scope:)
        @scope = scope
      end

      def call(params = {}, export_limit: nil)
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        page = export_limit ? 1 : [params[:page].to_i, 1].max
        per_page = export_limit || (params[:per_page].to_i.between?(1, MAX_PER_PAGE) ? params[:per_page].to_i : DEFAULT_PER_PAGE)
        where_sql, binds = build_filters(start_utc, end_utc, params, response_filters: true)

        responses = fetch_responses(where_sql, binds, page: page, per_page: per_page)
        if export_limit
          total = @scope.exec_query("SELECT COUNT(*) AS cnt FROM analytics.csat_fact cs WHERE #{where_sql}",
                                    binds).first['cnt'].to_i
          return { rows: responses, total: total }
        end

        build_response(
          from_date: from_date, to_date: to_date, start_utc: start_utc, end_utc: end_utc,
          params: params, aggregates: fetch_aggregates(where_sql, binds),
          where_sql: where_sql, binds: binds,
          responses: responses, page: page, per_page: per_page
        )
      end

      private

      def build_response(ctx)
        aggregates = ctx[:aggregates]
        {
          tab: TABS.include?(ctx[:params][:tab].to_s) ? ctx[:params][:tab].to_s : 'overall',
          from: ctx[:from_date].iso8601,
          to: ctx[:to_date].iso8601,
          timezone: @scope.timezone,
          csat_goal_pct: (@scope.setting || Omni::WorkspaceSetting.new).resolved_csat_goal_pct,
          kpis: build_kpis(aggregates[:kpi_row], ctx[:start_utc], ctx[:end_utc], ctx[:params]),
          distribution: aggregates[:distribution],
          trend: aggregates[:trends][:daily],
          trends: aggregates[:trends],
          by_platform: aggregates[:by_platform],
          by_channel: aggregates[:by_channel],
          by_agent: aggregates[:by_agent],
          dissatisfaction_reasons: aggregates[:dissatisfaction_reasons],
          responses: ctx[:responses],
          pagination: pagination(ctx[:page], ctx[:per_page], aggregates[:kpi_row]['total'].to_i)
        }
      end

      def pagination(page, per_page, total)
        { page: page, per_page: per_page, total: total,
          total_pages: total.zero? ? 1 : (total.to_f / per_page).ceil }
      end

      def build_kpis(kpi_row, start_utc, end_utc, params)
        total_filtered = kpi_row['total'].to_i
        satisfied = kpi_row['satisfied'].to_i
        # Surveys sent (the denominator) cannot be filtered by what the customer
        # answered, so the numerator ignores the answer filters too: Rating and
        # Dissatisfaction Reason (work order R8 B2).
        unfiltered_responses = total_filtered
        if params[:rating].present? || params[:dissatisfaction_reason].present?
          unfiltered_where, unfiltered_binds = build_filters(start_utc, end_utc, params, response_filters: false)
          unfiltered_responses = @scope.exec_query(
            "SELECT COUNT(*) AS cnt FROM analytics.csat_fact cs WHERE #{unfiltered_where}", unfiltered_binds
          ).first['cnt'].to_i
        end
        surveys_sent = count_surveys_sent(start_utc, end_utc, params)
        {
          csat_score_pct: pct(satisfied, total_filtered),
          avg_rating: kpi_row['avg_rating'].to_f,
          total_responses: total_filtered,
          surveys_sent: surveys_sent,
          response_rate_pct: surveys_sent.positive? ? [pct(unfiltered_responses, surveys_sent), 100.0].min : 0.0
        }
      end

      def pct(part, total)
        total.positive? ? ((part.to_f / total) * 100.0).round(1) : 0.0
      end

      def fetch_aggregates(where_sql, binds)
        CsatAggregates.new(scope: @scope).call(where_sql, binds)
      end

      # response_filters: the filters on what the customer answered (Rating,
      # Dissatisfaction Reason). They are skipped for the response-rate numerator.
      def build_filters(start_utc, end_utc, params, response_filters:)
        clauses = ['cs.account_id = ?', 'cs.created_at >= ?', 'cs.created_at < ?']
        binds = [@scope.account.id, start_utc, end_utc]
        @scope.append_workgroup_scope(clauses, binds, 'cs.workgroup_id', requested_wg_id: params[:workgroup_id])
        append_text_filter(clauses, binds, 'cs.platform', params[:platform])
        append_id_filter(clauses, binds, 'cs.inbox_id', params[:channel_id])
        if params[:agent_id].present?
          @scope.append_agent_scope(clauses, binds, 'cs.assigned_agent_id', requested_agent_id: params[:agent_id])
        end
        append_id_filter(clauses, binds, 'cs.display_id', params[:session_id])
        append_response_filters(clauses, binds, params) if response_filters
        [clauses.join(' AND '), binds]
      end

      # Dissatisfaction Reason is the reason text the customer left on a
      # dissatisfied response (feedback_message); catalog options list the
      # distinct values actually present. It is free text, so it is never
      # comma-split (work order R8 B3).
      def append_response_filters(clauses, binds, params)
        append_free_text_filter(clauses, binds, 'cs.feedback_message', params[:dissatisfaction_reason])
        return if params[:rating].blank?

        clauses << 'cs.rating = ?'
        binds << params[:rating].to_i
      end

      def count_surveys_sent(start_utc, end_utc, params)
        CsatSurveysSent.new(scope: @scope).count(start_utc, end_utc, params)
      end

      def fetch_responses(where_sql, binds, page:, per_page:)
        rows = @scope.exec_query(<<~SQL, [*binds, per_page, (page - 1) * per_page])
          SELECT
            cs.csat_response_id, cs.conversation_id, cs.display_id, cs.contact_name,
            cs.agent_name, cs.channel_name, cs.platform, cs.workgroup_name, cs.rating,
            cs.is_satisfied, cs.feedback_message, cs.created_at,
            COALESCE(survey.created_at, past.created_at) AS sent_at
          FROM analytics.csat_fact cs
          LEFT JOIN public.csat_survey_responses resp
            ON resp.id = cs.csat_response_id AND resp.account_id = cs.account_id
          LEFT JOIN public.messages survey
            ON survey.id = resp.message_id AND survey.account_id = cs.account_id
          LEFT JOIN omni.past_surveys past
            ON past.message_id = resp.message_id AND past.account_id = cs.account_id
          WHERE #{where_sql}
          ORDER BY cs.created_at DESC, cs.csat_response_id DESC
          LIMIT ? OFFSET ?
        SQL
        rows.map { |row| serialize_response_row(row) }
      end

      def serialize_response_row(row)
        {
          id: row['csat_response_id'].to_i, conversation_id: row['conversation_id'].to_i,
          session_id: row['display_id'].to_i, contact_name: row['contact_name'],
          agent_name: row['agent_name'], channel_name: row['channel_name'],
          platform: row['platform'], workgroup_name: row['workgroup_name'],
          rating: row['rating'].to_i,
          dissatisfaction_reason: row['is_satisfied'] ? nil : row['feedback_message'],
          feedback_message: row['feedback_message'],
          sent_at: row['sent_at'], created_at: row['created_at']
        }
      end
    end
  end
end
