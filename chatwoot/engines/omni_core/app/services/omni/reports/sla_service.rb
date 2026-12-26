# frozen_string_literal: true

module Omni
  module Reports
    # Targets met and missed, by policy, workgroup and agent. A target counts on the day it was decided.
    class SlaService
      def initialize(scope:)
        @scope = scope
      end

      def call(params = {})
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 7)
        where, binds = filters(start_utc, end_utc, params)
        rows = @scope.exec_query(grouped_sql(where), binds).to_a
        {
          from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone,
          kpis: numbers(rows).merge(breached_conversations: breached_conversations(where, binds)),
          policies: group(rows, 'policy_id', policy_names(rows)),
          workgroups: group(rows, 'workgroup_id', names(Omni::Workgroup.for_account(@scope.account.id), rows, 'workgroup_id')),
          agents: group(rows, 'user_id', names(::User.all, rows, 'user_id'))
        }
      end

      private

      def filters(start_utc, end_utc, params)
        clauses = ['t.account_id = ?', 't.settled_at >= ?', 't.settled_at < ?']
        binds = [@scope.account.id, start_utc, end_utc]
        @scope.append_workgroup_scope(clauses, binds, 't.workgroup_id', requested_wg_id: params[:workgroup_id])
        @scope.append_agent_scope(clauses, binds, 't.user_id', requested_agent_id: params[:agent_id]) if params[:agent_id].present?
        [clauses.join(' AND '), binds]
      end

      # One hash aggregate; the tables and the total are added up from its few rows.
      def grouped_sql(where)
        <<~SQL.squish
          SELECT t.policy_id, t.workgroup_id, t.user_id, MAX(t.policy_name) AS policy_name,
                 COUNT(*) AS total, COUNT(t.breached_at) AS missed
          FROM omni.sla_targets t WHERE #{where}
          GROUP BY t.policy_id, t.workgroup_id, t.user_id
        SQL
      end

      def breached_conversations(where, binds)
        @scope.exec_query(<<~SQL.squish, binds).first['n'].to_i
          SELECT COUNT(*) AS n FROM
            (SELECT t.conversation_id FROM omni.sla_targets t WHERE #{where} AND t.breached_at IS NOT NULL
             GROUP BY t.conversation_id) breached
        SQL
      end

      def numbers(rows)
        total = rows.sum { |r| r['total'].to_i }
        missed = rows.sum { |r| r['missed'].to_i }
        { met: total - missed, missed: missed, hit_rate: total.zero? ? nil : (100.0 * (total - missed) / total).round(1) }
      end

      def group(rows, key, labels)
        rows.select { |r| r[key] }.group_by { |r| r[key] }
            .map { |id, parts| { id: id, name: labels[id] || id.to_s }.merge(numbers(parts)) }
            .sort_by { |r| r[:name] }
      end

      def policy_names(rows)
        rows.to_h { |r| [r['policy_id'], r['policy_name']] }
      end

      def names(relation, rows, key)
        relation.where(id: rows.filter_map { |r| r[key] }.uniq).pluck(:id, :name).to_h
      end
    end
  end
end
