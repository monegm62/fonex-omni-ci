# frozen_string_literal: true

module Omni
  module Reports
    class AgentsPerformanceService
      include FilterClauses
      include AgentCsat

      def initialize(scope:)
        @scope = scope
      end

      def call(params = {})
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        agent_ids = @scope.scoped_agent_ids(params)
        return empty_performance(from_date, to_date) if agent_ids.empty?

        stats = load_all_stats(agent_ids, start_utc, end_utc, params)
        users = ::User.where(id: agent_ids).order(:name).select(:id, :name, :email)
        agents = users.map { |usr| build_agent_row(usr, stats) }

        {
          from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone,
          kpis: build_kpis(agents), agents: agents
        }
      end

      private

      def load_all_stats(agent_ids, start_utc, end_utc, params)
        {
          conv: fetch_conv_stats(agent_ids, start_utc, end_utc, params),
          event: fetch_event_stats(agent_ids, start_utc, end_utc),
          csat: agent_csat_stats(start_utc, end_utc, params.except(:agent_id), agent_ids: agent_ids),
          tickets: fetch_ticket_stats(agent_ids, start_utc, end_utc)
        }
      end

      def build_agent_row(usr, stats)
        cs = stats[:conv][usr.id] || {}
        es = stats[:event][usr.id] || {}
        ct = stats[:csat][usr.id] || {}
        {
          user_id: usr.id, name: usr.name, email: usr.email,
          handled: cs[:handled].to_i, resolved: cs[:resolved].to_i,
          avg_first_response_sec: cs[:avg_frt_sec].to_f,
          avg_resolution_sec: cs[:avg_res_sec].to_f,
          avg_handle_time_sec: cs[:avg_aht_sec].to_f,
          misses: es[:misses].to_i, transfers_out: es[:transfers].to_i, manual_joins: es[:manual_joins].to_i,
          avg_csat: ct[:avg_rating]&.to_f, csat_responses: ct[:responses].to_i,
          tickets_created: stats[:tickets].fetch(usr.id, 0)
        }
      end

      def build_kpis(agents)
        {
          total_agents: agents.size,
          total_handled: agents.sum { |a| a[:handled] },
          total_resolved: agents.sum { |a| a[:resolved] },
          total_misses: agents.sum { |a| a[:misses] },
          total_tickets: agents.sum { |a| a[:tickets_created] }
        }
      end

      def fetch_conv_stats(agent_ids, start_utc, end_utc, params)
        cte_sql, binds = ConversationMetrics.base_cte(
          account_id: @scope.account.id, start_utc: start_utc, end_utc: end_utc,
          conv_clauses: ['c.assignee_id IN (?)'], conv_binds: [agent_ids]
        )
        clauses = []
        @scope.append_workgroup_scope(clauses, binds, 'base.workgroup_id', requested_wg_id: params[:workgroup_id])
        rows = @scope.exec_query(<<~SQL, binds)
          #{cte_sql}
          SELECT
            base.assignee_id, COUNT(*) AS handled, COUNT(*) FILTER (WHERE base.status = 1) AS resolved,
            ROUND(AVG(base.first_response_sec)::numeric, 1) AS avg_frt_sec,
            ROUND(AVG(base.resolution_time_sec)::numeric, 1) AS avg_res_sec,
            ROUND(AVG(base.handle_time_sec)::numeric, 1) AS avg_aht_sec
          FROM base #{clauses.empty? ? '' : "WHERE #{clauses.join(' AND ')}"} GROUP BY base.assignee_id
        SQL
        rows.each_with_object({}) do |r, h|
          h[r['assignee_id'].to_i] = {
            handled: r['handled'].to_i, resolved: r['resolved'].to_i,
            avg_frt_sec: r['avg_frt_sec'].to_f, avg_res_sec: r['avg_res_sec'].to_f, avg_aht_sec: r['avg_aht_sec'].to_f
          }
        end
      end

      def fetch_event_stats(agent_ids, start_utc, end_utc)
        rows = @scope.exec_query(<<~SQL, [@scope.account.id, agent_ids, start_utc, end_utc])
          SELECT
            e.actor_user_id,
            COUNT(*) FILTER (WHERE e.event_type = 'handover_timeout') AS misses,
            COUNT(*) FILTER (WHERE e.event_type IN ('transferred_agent', 'transferred_workgroup')) AS transfers,
            COUNT(*) FILTER (WHERE e.event_type = 'manual_joined') AS manual_joins
          FROM omni.conversation_events e
          WHERE e.account_id = ? AND e.actor_user_id IN (?) AND e.occurred_at >= ? AND e.occurred_at < ?
          GROUP BY e.actor_user_id
        SQL
        rows.each_with_object({}) do |r, h|
          h[r['actor_user_id'].to_i] = { misses: r['misses'].to_i, transfers: r['transfers'].to_i, manual_joins: r['manual_joins'].to_i }
        end
      end

      def fetch_ticket_stats(agent_ids, start_utc, end_utc)
        Omni::Ticket.for_account(@scope.account.id)
                    .where(created_by_user_id: agent_ids)
                    .where('created_at >= ? AND created_at < ?', start_utc, end_utc)
                    .group(:created_by_user_id).count
      end

      def empty_performance(from_date, to_date)
        {
          from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone,
          kpis: { total_agents: 0, total_handled: 0, total_resolved: 0, total_misses: 0, total_tickets: 0 },
          agents: []
        }
      end
    end
  end
end
