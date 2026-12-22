# frozen_string_literal: true

require 'csv'

module Omni
  # Handles Contacts CSV dry-run preview, async CSV import via Chatwoot `DataImports::CreationService` (🟠 2),
  # and formula-safe CSV/XLSX export capped at 10,000 rows (🟠 4).
  class ContactImportExportService
    class ForbiddenError < StandardError; end
    class ValidationError < StandardError; end

    MAX_EXPORT_ROWS = 10_000
    MAX_DRY_RUN_PREVIEW = 20
    EXPORT_HEADERS = %w[id name email phone_number tags country location last_seen_at created_at].freeze

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def export(params:, format: 'csv')
      require_supervisor!
      rel = Omni::ContactQueryService.new(account: @account, params: params).filtered_relation
      total = rel.count
      truncated = total > MAX_EXPORT_ROWS
      contacts = rel.includes(:label_taggings, :labels).limit(MAX_EXPORT_ROWS).to_a
      rows = contacts.map { |c| export_row(c) }
      fmt = format.to_s.downcase == 'xlsx' ? 'xlsx' : 'csv'

      record_audit!('contact.exported', @account.id, { format: fmt, exported: rows.size, total: total, truncated: truncated })
      build_export_payload(fmt, rows, total, truncated)
    end

    # Synchronous dry-run preview: parses & validates CSV rows without writing to the database (🟠 2).
    def dry_run_csv(file)
      require_supervisor!
      validate_csv_upload!(file)
      raw = read_utf8_csv(file)
      csv = CSV.parse(raw, headers: true, skip_blanks: true)
      headers = Array(csv.headers).map { |h| h.to_s.strip.downcase }
      unless headers.intersect?(%w[name email identifier phone_number])
        raise ValidationError, 'CSV must include at least one of: name, email, identifier, phone_number'
      end

      analyze_dry_run_rows(csv)
    rescue CSV::MalformedCSVError => e
      raise ValidationError, "Malformed CSV: #{e.message}"
    end

    # Real import delegates to Chatwoot's async DataImport + DataImports::Csv jobs (🟠 2).
    def start_async_import!(file, name: nil)
      require_supervisor!
      validate_csv_upload!(file)
      data_import = ::DataImports::CreationService.new(
        account: @account,
        initiated_by: @user,
        source_params: { source_provider: 'csv', import_file: file, name: name.presence }
      ).perform
      raise ValidationError, 'Another contact import is already in progress' unless data_import

      record_audit!('contact.import_started', data_import.id, { name: data_import.name })
      serialize_import(data_import)
    rescue ArgumentError => e
      raise ValidationError, e.message
    end

    def serialize_import(data_import)
      errors = data_import.import_errors.order(:id).limit(100).map do |err|
        {
          id: err.id, row_number: err.details['row_number'], error_code: err.error_code,
          message: err.message, source_object_id: err.source_object_id
        }
      end
      failed_url = if data_import.failed_records.attached?
                     Rails.application.routes.url_helpers.rails_blob_path(data_import.failed_records, only_path: true)
                   end
      {
        id: data_import.id, name: data_import.name, status: data_import.status,
        total_records: data_import.total_records.to_i,
        processed_records: data_import.processed_records.to_i,
        stats: data_import.stats,
        errors_count: data_import.import_errors.count,
        errors: errors,
        failed_records_url: failed_url,
        created_at: data_import.created_at.iso8601,
        completed_at: data_import.completed_at&.iso8601
      }
    end

    private

    def require_supervisor!
      return if Omni::Rbac.at_least?(@role, 'supervisor')

      raise ForbiddenError, 'Supervisor or admin role required for bulk contact import/export'
    end

    def validate_csv_upload!(file)
      valid_file = file.respond_to?(:tempfile) || file.is_a?(ActionDispatch::Http::UploadedFile)
      raise ValidationError, 'CSV file is required' unless valid_file
      return if File.extname(file.original_filename.to_s).casecmp?('.csv')

      raise ValidationError, 'Only .csv files are accepted for contact imports'
    end

    def read_utf8_csv(file)
      file.tempfile.rewind
      raw = file.tempfile.read.to_s.force_encoding('UTF-8')
      raw = raw.encode('UTF-8', invalid: :replace, undef: :replace, replace: '') unless raw.valid_encoding?
      raw.delete_prefix("\uFEFF")
    end

    def analyze_dry_run_rows(csv)
      approved_labels = @account.labels.pluck(:title)
      preview = []
      errors = []
      csv.each_with_index do |row, idx|
        row_num = idx + 1
        data = row.to_h.transform_keys { |k| k.to_s.strip.downcase }
        row_err = validate_dry_run_row(data, approved_labels)
        errors << { row: row_num, message: row_err } if row_err
        next if preview.size >= MAX_DRY_RUN_PREVIEW

        preview << { row: row_num, name: data['name'], email: data['email'], phone_number: data['phone_number'],
                     labels: data['labels'], valid: row_err.nil?, error: row_err }
      end
      { total_rows: csv.size, valid_rows: csv.size - errors.size, error_rows: errors.size, preview: preview, errors: errors.first(100) }
    end

    def validate_dry_run_row(data, approved_labels)
      email = data['email'].to_s.strip
      phone = data['phone_number'].to_s.strip
      return 'Invalid email format' if email.present? && !Devise.email_regexp.match?(email)

      if phone.present?
        normalized = phone.start_with?('+') ? phone : "+#{phone}"
        return 'Invalid E.164 phone_number' unless /\A\+[1-9]\d{1,14}\z/.match?(normalized)
      end

      labels = data['labels'].to_s.split(',').map { |l| l.strip.downcase }.reject(&:blank?)
      unknown = labels - approved_labels
      return "Unknown labels: #{unknown.join(', ')}" if unknown.any?

      nil
    end

    def export_row(contact)
      [
        contact.id, contact.name.to_s, contact.email.to_s, contact.phone_number.to_s,
        contact.label_list.to_a.join(', '),
        (contact.additional_attributes || {})['country'].presence || contact.country_code.to_s,
        contact.location.to_s, contact.last_activity_at&.iso8601.to_s, contact.created_at.iso8601
      ]
    end

    def build_export_payload(fmt, rows, total, truncated)
      stamp = Time.current.strftime('%Y%m%d-%H%M%S')
      if fmt == 'xlsx'
        content = Omni::SimpleXlsxWriter.build(headers: EXPORT_HEADERS, rows: rows, sheet_name: 'Contacts')
        { content: content, content_type: Omni::SimpleXlsxWriter::CONTENT_TYPE, filename: "contacts-#{stamp}.xlsx",
          total: total, exported: rows.size, truncated: truncated, limit: MAX_EXPORT_ROWS }
      else
        csv_data = Omni::InboxExportService::CSV_UTF8_BOM + CSV.generate(headers: true) do |csv|
          csv << EXPORT_HEADERS
          rows.each { |r| csv << r.map { |c| Omni::InboxExportService.neutralize_csv_cell(c) } }
        end
        { content: csv_data, content_type: 'text/csv; charset=utf-8', filename: "contacts-#{stamp}.csv",
          total: total, exported: rows.size, truncated: truncated, limit: MAX_EXPORT_ROWS }
      end
    end

    def record_audit!(action, target_id, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Contact', target_id: target_id, metadata: metadata, request: @request
      )
    end
  end
end
