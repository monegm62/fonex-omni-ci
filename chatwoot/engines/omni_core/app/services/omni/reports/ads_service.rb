# frozen_string_literal: true

module Omni
  module Reports
    # Conversations, resolved, orders and sales value per ad. A conversation belongs to the
    # period its ad message arrived in; its confirmed or paid orders are counted whenever made.
    # No ad cost: Meta's marketing API is never called.
    class AdsService
      include FilterClauses

      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100
      # The ad id, else the link's ref: one row per ad.
      KEY_SQL = "COALESCE(ar.source_id, ar.ref, '')"

      def initialize(scope:)
        @scope = scope
      end

      def call(params = {}, export_limit: nil)
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        from_sql, binds = scoped(start_utc, end_utc, params)
        page = export_limit ? 1 : [params[:page].to_i, 1].max
        per_page = export_limit || (params[:per_page].to_i.between?(1, MAX_PER_PAGE) ? params[:per_page].to_i : DEFAULT_PER_PAGE)
        rows = fetch_rows(from_sql, binds, per_page, (page - 1) * per_page)
        total = rows.first ? rows.first['total_count'].to_i : 0
        orders = fetch_orders(from_sql, binds, rows.map { |r| r['ad_key'] })

        { from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone,
          rows: rows.map { |row| serialize(row, orders.fetch(row['ad_key'], [])) },
          pagination: { page: page, per_page: per_page, total: total,
                        total_pages: total.zero? ? 1 : (total.to_f / per_page).ceil } }
      end

      private

      def scoped(start_utc, end_utc, params)
        clauses = ['ar.account_id = ?', 'ar.received_at >= ?', 'ar.received_at < ?']
        binds = [@scope.account.id, start_utc, end_utc]
        @scope.append_workgroup_scope(clauses, binds, WorkgroupSql::ID_SQL, requested_wg_id: params[:workgroup_id])
        append_id_filter(clauses, binds, 'c.inbox_id', params[:channel_id])
        joins = WorkgroupSql.joins_sql(account_sql: 'ar.account_id', conversation_id_sql: 'ar.conversation_id',
                                       team_id_sql: 'c.team_id')
        sql = 'FROM omni.ad_referrals ar ' \
              'INNER JOIN public.conversations c ON c.id = ar.conversation_id AND c.account_id = ar.account_id ' \
              "#{joins} WHERE #{clauses.join(' AND ')}"
        [sql, binds]
      end

      def fetch_rows(from_sql, binds, limit, offset)
        resolved = ::Conversation.statuses[:resolved]
        @scope.exec_query(<<~SQL, [*binds, limit, offset])
          SELECT #{KEY_SQL} AS ad_key, MAX(ar.source_id) AS ad_id, MAX(ar.headline) AS title,
                 MAX(ar.source_url) AS url, MIN(ar.source_type) AS source_type, MIN(ar.platform) AS platform,
                 COUNT(*) AS conversations, COUNT(*) FILTER (WHERE c.status = #{resolved.to_i}) AS resolved,
                 COUNT(*) OVER () AS total_count
          #{from_sql}
          GROUP BY #{KEY_SQL}
          ORDER BY conversations DESC, ad_key
          LIMIT ? OFFSET ?
        SQL
      end

      # Money is never summed across currencies.
      def fetch_orders(from_sql, binds, keys)
        return {} if keys.empty?

        rows = @scope.exec_query(<<~SQL, [*binds, keys])
          WITH ads AS (SELECT ar.conversation_id, #{KEY_SQL} AS ad_key #{from_sql})
          SELECT ads.ad_key, so.currency, COUNT(*) AS orders, SUM(so.amount_cents) AS amount_cents
          FROM ads INNER JOIN omni.sales_orders so
            ON so.conversation_id = ads.conversation_id AND so.status IN ('confirmed', 'paid')
          WHERE so.account_id = #{@scope.account.id.to_i} AND ads.ad_key IN (?)
          GROUP BY ads.ad_key, so.currency
          ORDER BY so.currency
        SQL
        rows.to_a.group_by { |row| row['ad_key'] }
      end

      def serialize(row, orders)
        { ad_id: row['ad_id'], key: row['ad_key'], title: row['title'], url: row['url'], source_type: row['source_type'],
          platform: row['platform'], conversations: row['conversations'].to_i, resolved: row['resolved'].to_i,
          orders: orders.sum { |o| o['orders'].to_i },
          sales: orders.map { |o| { currency: o['currency'], amount_cents: o['amount_cents'].to_i } } }
      end
    end
  end
end
