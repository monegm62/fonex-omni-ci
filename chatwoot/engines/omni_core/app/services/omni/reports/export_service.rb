# frozen_string_literal: true

require 'csv'

module Omni
  module Reports
    class ExportService
      include CardExport

      MAX_ROWS = 10_000
      # Historical tabs that show a detail table; the others export the trend.
      DETAIL_TABS = %w[routed abandoned misses transfers manual_joined].freeze
      # Spreadsheet apps read a CSV as UTF-8 (Arabic names) only with a BOM.
      UTF8_BOM = "\uFEFF"
      EXTRACTORS = {
        'live-performance' => :extract_live,
        'historical-performance' => :extract_historical,
        'csat' => :extract_csat,
        'agents-adherence' => :extract_adherence,
        'text-search' => :extract_text_search,
        'sales-insights' => :extract_sales,
        'conversations-labels' => :extract_labels,
        'agents-activity' => :extract_agents_activity,
        'ads' => :extract_ads,
        'agents-performance' => :extract_agents_performance,
        'sla' => :extract_sla
      }.freeze

      Result = Struct.new(:filename, :content_type, :body, :total_count, :exported_count, :truncated, keyword_init: true)

      def initialize(scope:, request: nil)
        @scope = scope
        @request = request
      end

      def call(slug:, format:, params: {})
        method_name = EXTRACTORS[slug.to_s]
        raise ArgumentError, "Unsupported report slug: #{slug}" unless method_name

        card = params[:card].presence
        headers, rows, total_count = card ? extract_card(slug.to_s, card, params.except(:card)) : send(method_name, params)
        capped_rows = rows.first(MAX_ROWS)
        truncated = total_count > MAX_ROWS
        build_result(slug.to_s, format, headers, capped_rows, total_count, truncated)
      end

      private

      def build_result(slug, format, headers, rows, total_count, truncated)
        fmt = format.to_s.downcase == 'xlsx' ? 'xlsx' : 'csv'
        stamp = Time.current.utc.strftime('%Y%m%d_%H%M%S')
        if fmt == 'xlsx'
          body = Omni::SimpleXlsxWriter.build(sheet_name: slug[0, 31], headers: headers, rows: rows)
          Result.new(filename: "report_#{slug}_#{stamp}.xlsx",
                     content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                     body: body, total_count: total_count, exported_count: rows.size, truncated: truncated)
        else
          Result.new(filename: "report_#{slug}_#{stamp}.csv", content_type: 'text/csv; charset=utf-8',
                     body: build_csv(headers, rows), total_count: total_count,
                     exported_count: rows.size, truncated: truncated)
        end
      end

      def extract_live(params)
        data = LivePerformanceService.new(scope: @scope).call(params, export_limit: MAX_ROWS)
        hash_rows_table(data[:rows], data[:total])
      end

      # The tab's detail table, whole. Tabs without a table (Overall, Metrics)
      # export the trend buckets.
      def extract_historical(params)
        data = HistoricalPerformanceService.new(scope: @scope).call(params, export_limit: MAX_ROWS)
        return hash_rows_table(data[:rows], data[:pagination][:total]) if DETAIL_TABS.include?(data[:tab])

        rows = data[:trend].map { |r| [r[:bucket], r[:total], r[:resolved], r[:abandoned]] }
        [%w[Bucket Total Resolved Abandoned], rows, rows.size]
      end

      def extract_csat(params)
        data = CsatService.new(scope: @scope).call(params, export_limit: MAX_ROWS)
        hash_rows_table(data[:rows], data[:total])
      end

      def extract_adherence(params)
        data = AdherenceService.new(scope: @scope).call(params, export_limit: MAX_ROWS)
        return extract_adherence_reference(data) if data[:reference]

        rows = data[:agents].map do |r|
          [r[:name], r[:shift_status] == 'no_shift' ? 'No shift' : r[:shift_name], r[:scheduled_min],
           r[:ready_min], r[:adherence_pct] || 'No shift', r[:conformance_pct] || 'No shift',
           r[:late_login_min], r[:early_logout_min], r[:break_overuse_min]]
        end
        [%w[Agent Shift ScheduledMin ReadyMin AdherencePct ConformancePct LateLoginMin EarlyLogoutMin BreakOveruseMin], rows, rows.size]
      end

      # Reference tabs (R7 B6): tab 1 exports the Details table, tab 2
      # the Not Ready breakdown table.
      def extract_adherence_reference(data)
        if data[:tab] == 'not_ready_breakdown'
          rows = data[:reference][:breaks].map do |r|
            [r[:name], r[:shift_date], r[:break_start], r[:break_end], r[:break_duration_min], r[:break_number], r[:break_reason]]
          end
          [%w[AgentName ShiftDate BreakStart BreakEnd BreakDurationMin BreakNumber BreakReason], rows,
           data[:reference][:pagination][:total]]
        else
          rows = data[:reference][:details].map do |r|
            [r[:name], r[:shift_date], r[:shift_start], r[:shift_end], r[:total_shift_hours],
             r[:total_not_ready_min], r[:not_ready_count], r[:longest_not_ready_min], r[:not_ready_adherence]]
          end
          [%w[Agent ShiftDate ShiftStart ShiftEnd TotalShiftHours TotalNotReadyMinutes NotReadyCount
              LongestNotReadyMin NotReadyAdherence], rows, data[:reference][:pagination][:total]]
        end
      end

      def extract_text_search(params)
        data = TextSearchService.new(scope: @scope, request: @request).call(params, export_limit: MAX_ROWS)
        rows = data[:rows].map do |r|
          [r[:session_id], r[:contact_name], r[:channel_name], r[:agent_name], r[:message_type], r[:content], r[:created_at]]
        end
        [%w[SessionID Contact Channel Agent MessageType Content Timestamp], rows, data[:total]]
      end

      def extract_sales(params)
        data = SalesInsightsService.new(scope: @scope).call(params, export_limit: MAX_ROWS)
        rows = data[:rows].map do |r|
          [r[:external_order_id], r[:source_platform], r[:status], r[:currency], (r[:amount_cents] / 100.0).round(2),
           r[:channel_name], r[:agent_name], r[:ordered_at]]
        end
        [%w[OrderID Platform Status Currency Amount Channel Agent OrderedAt], rows, data[:total]]
      end

      # The Sessions table, whole. The per-label summary is the card "labels".
      def extract_labels(params)
        data = LabelsReportService.new(scope: @scope).call(params, export_limit: MAX_ROWS)
        hash_rows_table(data[:sessions], data[:pagination][:total])
      end

      def extract_ads(params)
        data = AdsService.new(scope: @scope).call(params, export_limit: MAX_ROWS)
        rows = data[:rows].map do |r|
          sales = r[:sales].map { |s| "#{(s[:amount_cents] / 100.0).round(2)} #{s[:currency]}" }.join('; ')
          [r[:title], r[:ad_id], r[:platform], r[:conversations], r[:resolved], r[:orders], sales]
        end
        [%w[Ad AdID Platform Conversations Resolved Orders SalesValue], rows, data[:pagination][:total]]
      end

      def extract_agents_activity(params)
        data = AgentsActivityService.new(scope: @scope).call(params)
        rows = data[:agents].map do |r|
          [r[:name], r[:ready_sec], r[:not_ready_sec], r[:offline_sec], r[:disconnected_sec], r[:transitions_count]]
        end
        [%w[Agent ReadySec NotReadySec OfflineSec DisconnectedSec Transitions], rows, rows.size]
      end

      def extract_agents_performance(params)
        data = AgentsPerformanceService.new(scope: @scope).call(params)
        rows = data[:agents].map do |r|
          [r[:name], r[:handled], r[:resolved], r[:misses], r[:transfers_out], r[:manual_joins],
           r[:avg_first_response_sec], r[:avg_handle_time_sec], r[:avg_resolution_sec], r[:avg_csat], r[:tickets_created]]
        end
        headers = %w[Agent Handled Resolved Misses TransfersOut ManualJoins AvgFRTSec AvgAHTSec AvgResolutionSec AvgCSAT TicketsCreated]
        [headers, rows, rows.size]
      end

      def extract_sla(params)
        data = SlaService.new(scope: @scope).call(params)
        rows = { 'Policy' => data[:policies], 'Workgroup' => data[:workgroups], 'Agent' => data[:agents] }.flat_map do |group, list|
          list.map { |r| [group, r[:name], r[:met], r[:missed], r[:hit_rate]] }
        end
        [%w[Group Name Met Breached HitRatePct], rows, rows.size]
      end

      def build_csv(headers, rows)
        UTF8_BOM + CSV.generate(force_quotes: false) do |csv|
          csv << headers
          rows.each { |row| csv << row.map { |cell| Omni::InboxExportService.neutralize_csv_cell(cell) } }
        end
      end
    end
  end
end
