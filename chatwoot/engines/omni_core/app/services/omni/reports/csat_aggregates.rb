# frozen_string_literal: true

module Omni
  module Reports
    # The CSAT aggregates pass (work order R7 B5): one grouping-sets
    # query over csat_fact producing the distribution, trends and every
    # breakdown. Split from CsatService for class length; the service
    # owns params, KPIs, surveys-sent and the responses table.
    class CsatAggregates
      include GroupingSets

      # Dimensions of the single aggregates pass over csat_fact, in
      # GROUPING() order. Each grouping set is one reference card series
      # (work order R7 B5): rating distribution, CSAT % by platform /
      # channel / agent, daily/weekly/monthly CSAT % lines, and the
      # Dissatisfaction Reason donut.
      DIMENSIONS = %i[rating platform channel agent day week month reason].freeze
      GROUPING_SETS = {
        kpi: [], distribution: %i[rating], daily: %i[day], weekly: %i[week],
        monthly: %i[month], by_platform: %i[platform], by_channel: %i[channel],
        by_agent: %i[agent], reasons: %i[reason]
      }.freeze

      def initialize(scope:)
        @scope = scope
      end

      # KPIs, distribution, trends and every breakdown in one pass over
      # the filtered responses instead of a csat_fact scan per card.
      # Buckets are local dates in the workspace timezone.
      def call(where_sql, binds)
        dims = dimension_sql
        rows = @scope.exec_query(<<~SQL, [*timezone_binds(dims, 2), *binds, *timezone_binds(dims, 1)])
          SELECT
            GROUPING(#{dimension_list(dims)}) AS grouping_mask,
            #{dimension_aliases(dims)},
            COUNT(*) AS total,
            COUNT(*) FILTER (WHERE cs.is_satisfied) AS satisfied,
            COUNT(*) FILTER (WHERE NOT cs.is_satisfied) AS dissatisfied,
            ROUND(AVG(cs.rating)::numeric, 2) AS avg_rating
          FROM analytics.csat_fact cs
          WHERE #{where_sql}
          GROUP BY GROUPING SETS (
            #{grouping_sets_sql(dims)}
          )
        SQL
        serialize_aggregates(partition_rows(rows))
      end

      private

      def pct(part, total)
        total.positive? ? ((part.to_f / total) * 100.0).round(1) : 0.0
      end

      def dimension_sql
        bucket = lambda do |unit|
          "date_trunc('#{unit}', (cs.created_at AT TIME ZONE 'UTC') AT TIME ZONE ?)::date"
        end
        {
          rating: 'cs.rating', platform: 'cs.platform', channel: 'cs.inbox_id',
          agent: 'cs.assigned_agent_id',
          day: bucket.call('day'), week: bucket.call('week'), month: bucket.call('month'),
          reason: 'cs.feedback_message'
        }
      end

      def serialize_aggregates(grouped)
        {
          kpi_row: grouped[:kpi].first || {},
          distribution: serialize_distribution(grouped[:distribution]),
          trends: {
            daily: serialize_trend(grouped[:daily], 'day'),
            weekly: serialize_trend(grouped[:weekly], 'week'),
            monthly: serialize_trend(grouped[:monthly], 'month')
          },
          by_platform: serialize_breakdown(grouped[:by_platform]) { |row| row['platform'] || 'Unknown' },
          by_channel: serialize_breakdown(grouped[:by_channel], channel_names(grouped[:by_channel])),
          by_agent: serialize_breakdown(grouped[:by_agent], agent_names(grouped[:by_agent])),
          dissatisfaction_reasons: serialize_reasons(grouped[:reasons])
        }
      end

      def serialize_distribution(rows)
        by_rating = rows.each_with_object({}) { |r, h| h[r['rating'].to_i] = r['total'].to_i }
        (1..5).map { |rating| { rating: rating, count: by_rating.fetch(rating, 0) } }
      end

      def serialize_trend(rows, bucket_key)
        rows.sort_by { |row| row[bucket_key].to_s }.map do |row|
          total = row['total'].to_i
          {
            bucket: row[bucket_key].to_s,
            total: total,
            csat_score_pct: pct(row['satisfied'].to_i, total),
            avg_rating: row['avg_rating'].to_f
          }
        end
      end

      # CSAT % breakdown rows; the block (or id->name map) names each row.
      def serialize_breakdown(rows, names = nil, &name_block)
        rows.sort_by { |row| -row['total'].to_i }.first(50).map do |row|
          total = row['total'].to_i
          {
            name: name_block ? name_block.call(row) : (names[row_id(row)] || 'Unassigned'),
            total: total,
            csats: row['satisfied'].to_i,
            dsats: row['dissatisfied'].to_i,
            csat_score_pct: pct(row['satisfied'].to_i, total)
          }
        end
      end

      def row_id(row)
        (row['channel'] || row['agent'])&.to_i
      end

      def channel_names(rows)
        ids = rows.filter_map { |row| row['channel']&.to_i }
        ::Inbox.where(account_id: @scope.account.id, id: ids).pluck(:id, :name).to_h
      end

      def agent_names(rows)
        ids = rows.filter_map { |row| row['agent']&.to_i }
        ::User.where(id: ids).pluck(:id, :name).to_h
      end

      # Dissatisfaction Reason is the feedback text left on a dissatisfied
      # response (rating <= 3); satisfied feedback is not a reason.
      def serialize_reasons(rows)
        reasons = rows.filter_map do |row|
          reason = row['reason'].to_s.strip
          count = row['dissatisfied'].to_i
          { reason: reason, count: count } if reason.present? && count.positive?
        end
        reasons.sort_by { |row| -row[:count] }.first(20)
      end
    end
  end
end
