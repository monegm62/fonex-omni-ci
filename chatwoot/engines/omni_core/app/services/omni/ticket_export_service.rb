# frozen_string_literal: true

require 'csv'

module Omni
  # Exports visibility-scoped filtered tickets to CSV or XLSX with formula neutralization
  # and a hard 10,000-row cap reported via response headers (🟡 8).
  class TicketExportService
    MAX_EXPORT_ROWS = 10_000
    HEADERS = %w[
      ticket_number subject type priority status workgroup assignee
      contact channel due_at created_at updated_at
    ].freeze

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def export(params:, format: 'csv')
      raise Omni::TicketService::ForbiddenError, 'Collaborators cannot export tickets' unless Omni::Rbac.can?(@role, :tickets_export)

      rel = Omni::TicketQueryService.new(
        account: @account, user: @user, role: @role, params: params
      ).filtered_relation

      total = rel.count
      truncated = total > MAX_EXPORT_ROWS
      tickets = rel.includes(:workgroup, :assignee, :contact, :inbox).limit(MAX_EXPORT_ROWS).to_a
      rows = tickets.map { |t| row_for(t) }
      fmt = format.to_s.downcase == 'xlsx' ? 'xlsx' : 'csv'

      record_audit!(fmt, rows.size, total, truncated)
      build_payload(fmt, rows, total, truncated)
    end

    private

    def row_for(ticket)
      [
        ticket.display_number,
        ticket.subject,
        ticket.ticket_type,
        ticket.priority,
        ticket.status,
        ticket.workgroup&.name.to_s,
        ticket.assignee&.name.to_s,
        ticket.contact&.name.to_s,
        ticket.inbox&.name.to_s,
        ticket.due_at&.iso8601.to_s,
        ticket.created_at.iso8601,
        ticket.updated_at.iso8601
      ]
    end

    def build_payload(fmt, rows, total, truncated)
      stamp = Time.current.strftime('%Y%m%d-%H%M%S')
      if fmt == 'xlsx'
        content = Omni::SimpleXlsxWriter.build(headers: HEADERS, rows: rows, sheet_name: 'Tickets')
        { content: content, content_type: Omni::SimpleXlsxWriter::CONTENT_TYPE, filename: "tickets-#{stamp}.xlsx",
          total: total, exported: rows.size, truncated: truncated, limit: MAX_EXPORT_ROWS }
      else
        content = build_csv(rows)
        { content: content, content_type: 'text/csv; charset=utf-8', filename: "tickets-#{stamp}.csv",
          total: total, exported: rows.size, truncated: truncated, limit: MAX_EXPORT_ROWS }
      end
    end

    def build_csv(rows)
      Omni::InboxExportService::CSV_UTF8_BOM + CSV.generate(headers: true) do |csv|
        csv << HEADERS
        rows.each do |row|
          csv << row.map { |cell| Omni::InboxExportService.neutralize_csv_cell(cell) }
        end
      end
    end

    def record_audit!(fmt, exported, total, truncated)
      Omni::AuditLog.record!(
        action: 'ticket.exported', actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Omni::Ticket', target_id: @account.id,
        metadata: { format: fmt, exported: exported, total: total, truncated: truncated, limit: MAX_EXPORT_ROWS },
        request: @request
      )
    end
  end
end
