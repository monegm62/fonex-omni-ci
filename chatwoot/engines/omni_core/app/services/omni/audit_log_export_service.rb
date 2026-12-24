# frozen_string_literal: true

require 'csv'

module Omni
  # Phase 11 B4: CSV export of filtered workspace audit logs, reusing the product's
  # 10,000-row cap and Omni::InboxExportService formula neutralization (=, +, -, @).
  class AuditLogExportService
    MAX_EXPORT_ROWS = 10_000
    HEADERS = %w[
      id created_at action actor_user_id actor_name actor_email
      target_type target_id ip_address metadata
    ].freeze

    def initialize(account:, user:, request: nil)
      @account = account
      @user = user
      @request = request
    end

    def export(params: {})
      query = Omni::AuditLogQueryService.new(account: @account, params: params)
      rel = query.filtered_relation
      total = rel.count
      truncated = total > MAX_EXPORT_ROWS
      rows = query.serialize_rows(rel.limit(MAX_EXPORT_ROWS).to_a)

      csv_content = build_csv(rows)
      Omni::AuditLog.record!(
        action: 'audit_log.exported',
        actor_user_id: @user.id,
        account_id: @account.id,
        target_type: 'Omni::AuditLog',
        target_id: @account.id,
        metadata: { exported: rows.size, total: total, truncated: truncated, limit: MAX_EXPORT_ROWS },
        request: @request
      )

      stamp = Time.current.strftime('%Y%m%d-%H%M%S')
      {
        content: csv_content,
        content_type: 'text/csv; charset=utf-8',
        filename: "audit-logs-#{stamp}.csv",
        total: total,
        exported: rows.size,
        truncated: truncated,
        limit: MAX_EXPORT_ROWS
      }
    end

    private

    def build_csv(rows)
      Omni::InboxExportService::CSV_UTF8_BOM + CSV.generate(headers: true) do |csv|
        csv << HEADERS
        rows.each do |row|
          cells = [
            row[:id],
            row[:created_at],
            row[:action],
            row[:actor_user_id],
            row[:actor_name],
            row[:actor_email],
            row[:target_type],
            row[:target_id],
            row[:ip_address],
            row[:metadata].present? ? row[:metadata].to_json : ''
          ]
          csv << cells.map { |cell| Omni::InboxExportService.neutralize_csv_cell(cell) }
        end
      end
    end
  end
end
