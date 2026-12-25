# frozen_string_literal: true

module Omni
  module Reports
    # Per-card export (work order R8 F1): `card` names one aggregate of the
    # dashboard response by its key path (`by_agent`, `trends.daily`, ...).
    # The dashboard service runs with the caller's scope and filters, so a
    # card export can only contain what the dashboard already returns to
    # that user. Paged tables are refused here: they export in full through
    # the slug's table extractor (no `card` param).
    module CardExport
      CARD_SERVICES = {
        'live-performance' => 'LivePerformanceService', 'historical-performance' => 'HistoricalPerformanceService',
        'csat' => 'CsatService', 'agents-adherence' => 'AdherenceService', 'sales-insights' => 'SalesInsightsService',
        'conversations-labels' => 'LabelsReportService', 'agents-activity' => 'AgentsActivityService',
        'agents-performance' => 'AgentsPerformanceService'
      }.freeze
      CARD_KEY = /\A[a-z_]+(\.[a-z_]+){0,2}\z/
      PAGED_CARDS = %w[rows responses orders sessions reference.details reference.breaks].freeze
      HANDLED_SLUGS = %w[live-performance historical-performance].freeze

      private

      def extract_card(slug, card, params)
        return extract_handled_rows(slug, params) if card == 'handled_rows'

        service_name = CARD_SERVICES[slug]
        raise ArgumentError, "Unsupported card: #{card}" unless service_name && card.match?(CARD_KEY)
        raise ArgumentError, "Card #{card} is a paged table; export it without the card parameter" if PAGED_CARDS.include?(card)

        data = card_service_data(slug, service_name, params.merge(card: card))
        rows = card_rows(card.split('.').reduce(data) { |node, key| node.is_a?(Hash) ? node[key.to_sym] : nil })
        raise ArgumentError, "Unsupported card: #{card}" if rows.nil?

        hash_rows_table(rows, rows.size)
      end

      # Historical computes only the series of the requested tab; a card export
      # may name any series, so it names its own (review of phases 4-6 H1).
      def card_service_data(slug, service_name, params)
        service = Omni::Reports.const_get(service_name).new(scope: @scope)
        slug == 'historical-performance' ? service.call(params, all_sets: true) : service.call(params)
      end

      # Handled Conversations Details (Routed tab) is a second paged table of
      # the same dashboard, so it exports whole like the main table.
      def extract_handled_rows(slug, params)
        raise ArgumentError, 'Unsupported card: handled_rows' unless HANDLED_SLUGS.include?(slug)

        limit = ExportService::MAX_ROWS
        if slug == 'live-performance'
          data = LivePerformanceService.new(scope: @scope).call(params, export_limit: limit, export_table: :handled)
          return hash_rows_table(data[:rows], data[:total])
        end
        data = HistoricalPerformanceService.new(scope: @scope).call(params, export_limit: limit)
        hash_rows_table(data[:handled_rows], data[:handled_pagination][:total])
      end

      # Keys are code-defined today; neutralised anyway in case a table is
      # ever keyed by user text.
      def hash_rows_table(rows, total)
        headers = rows.flat_map(&:keys).uniq
        return [['no_rows'], [], total] if headers.empty?

        safe_headers = headers.map { |header| Omni::InboxExportService.neutralize_csv_cell(header.to_s) }
        [safe_headers, rows.map { |row| headers.map { |header| card_cell(row[header]) } }, total]
      end

      # An array of flat objects is a table; one flat object is a one-row
      # table (a KPI group). Anything else is not exportable as a card.
      def card_rows(value)
        return value if value.is_a?(Array) && value.all?(Hash)
        return [value] if value.is_a?(Hash) && value.values.none? { |item| item.is_a?(Hash) || item.is_a?(Array) }

        nil
      end

      def card_cell(value)
        value.is_a?(Hash) || value.is_a?(Array) ? value.to_json : value
      end
    end
  end
end
