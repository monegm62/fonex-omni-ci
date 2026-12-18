# frozen_string_literal: true

require 'csv'

module Omni
  # Synchronous CSV and JSON FAQ importer (max 5 MB / 2,000 rows; no XLSX reader per 🟠 4).
  # Supports dry_run preview, EN/AR column headers, skip|update duplicate policy, and measures duration_ms (🟠 2).
  class FaqImportService
    class ValidationError < StandardError; end

    MAX_BYTES = 5.megabytes
    MAX_ROWS = 2_000
    MAX_PREVIEW = 20
    ALLOWED_EXTS = %w[.csv .json].freeze

    def initialize(account:, user:, request: nil)
      @account = account
      @user = user
      @request = request
    end

    def import!(file:, default_language: 'en', on_duplicate: 'skip', dry_run: false)
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      rows = parse_file!(file)
      raise ValidationError, "Import exceeds maximum of #{MAX_ROWS} rows" if rows.size > MAX_ROWS

      default_lang = default_language.to_s.strip.downcase.presence || 'en'
      policy = on_duplicate.to_s == 'update' ? 'update' : 'skip'

      result = dry_run ? run_dry(rows, default_lang) : commit_rows!(rows, default_lang, policy)
      duration_ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round(2)

      unless dry_run
        Omni::AuditLog.record!(
          action: 'faq.imported', actor_user_id: @user.id, account_id: @account.id,
          target_type: 'Omni::Faq', target_id: @account.id,
          metadata: result.slice(:imported_count, :updated_count, :skipped_count).merge(duration_ms: duration_ms),
          request: @request
        )
      end

      result.merge(duration_ms: duration_ms)
    end

    private

    def parse_file!(file)
      valid_file = file.respond_to?(:tempfile) || file.is_a?(ActionDispatch::Http::UploadedFile)
      raise ValidationError, 'Import file is required' unless valid_file

      ext = File.extname(file.original_filename.to_s).downcase
      raise ValidationError, 'Only .csv and .json files are supported for FAQ import' unless ALLOWED_EXTS.include?(ext)

      file.tempfile.rewind
      raw = file.tempfile.read.to_s
      raise ValidationError, 'Import file exceeds 5 MB limit' if raw.bytesize > MAX_BYTES

      utf8 = raw.force_encoding('UTF-8')
      utf8 = utf8.encode('UTF-8', invalid: :replace, undef: :replace, replace: '') unless utf8.valid_encoding?
      utf8 = utf8.delete_prefix("\uFEFF")

      ext == '.json' ? parse_json!(utf8) : parse_csv!(utf8)
    end

    def parse_csv!(text)
      CSV.parse(text, headers: true, skip_blanks: true).map(&:to_h)
    rescue CSV::MalformedCSVError => e
      raise ValidationError, "Malformed CSV: #{e.message}"
    end

    def parse_json!(text)
      parsed = JSON.parse(text)
      parsed = parsed['faqs'] if parsed.is_a?(Hash) && parsed['faqs'].is_a?(Array)
      raise ValidationError, 'JSON must be an array of FAQ objects' unless parsed.is_a?(Array)

      parsed.map { |item| item.is_a?(Hash) ? item : {} }
    rescue JSON::ParserError => e
      raise ValidationError, "Malformed JSON: #{e.message}"
    end

    def normalize_row(raw, default_lang)
      down = raw.transform_keys { |k| k.to_s.strip.downcase }
      title = (down['title'] || down['question'] || down['العنوان'] || down['السؤال']).to_s.strip
      answer = (down['answer'] || down['الإجابة'] || down['الاجابة']).to_s.strip
      lang = (down['language'] || down['lang'] || down['اللغة']).to_s.strip.downcase.presence || default_lang
      category = (down['category'] || down['التصنيف']).to_s.strip
      { title: title, answer: answer, language: lang, category: category }
    end

    def validate_row(norm)
      return 'Title is required' if norm[:title].blank?
      return 'Title exceeds 300 characters' if norm[:title].length > 300
      return 'Answer is required' if norm[:answer].blank?
      return 'Invalid language code' unless Omni::Faq::LANGUAGE_CODE_REGEX.match?(norm[:language])

      nil
    end

    def run_dry(rows, default_lang)
      preview = []
      errors = []
      rows.each_with_index do |raw, idx|
        norm = normalize_row(raw, default_lang)
        err = validate_row(norm)
        errors << { row: idx + 1, message: err } if err
        preview << norm.merge(row: idx + 1, valid: err.nil?, error: err) if preview.size < MAX_PREVIEW
      end
      { imported_count: 0, updated_count: 0, skipped_count: 0, total_rows: rows.size,
        valid_rows: rows.size - errors.size, preview: preview, errors: errors.first(100) }
    end

    def commit_rows!(rows, default_lang, policy)
      counts = { imported: 0, updated: 0, skipped: 0 }
      errors = []
      existing = load_existing_map
      now = Time.current
      inserts = []

      rows.each_with_index do |raw, idx|
        norm = normalize_row(raw, default_lang)
        err = validate_row(norm)
        if err
          errors << { row: idx + 1, message: err }
          next
        end
        key = [norm[:language], norm[:title].downcase]
        handle_valid_row(key, norm, existing, inserts, counts, policy, now)
      end

      insert_batch!(inserts) if inserts.any?
      { imported_count: counts[:imported], updated_count: counts[:updated], skipped_count: counts[:skipped],
        total_rows: rows.size, preview: [], errors: errors.first(100) }
    end

    def load_existing_map
      Omni::Faq.for_account(@account.id).pluck(:id, :language, :title)
               .each_with_object({}) { |(id, lang, title), acc| acc[[lang, title.downcase]] = id }
    end

    def handle_valid_row(key, norm, existing, inserts, counts, policy, now)
      if existing.key?(key)
        if policy == 'update' && existing[key]
          Omni::Faq.for_account(@account.id).where(id: existing[key]).update_all(
            answer: norm[:answer], category: norm[:category], updated_by_user_id: @user.id, updated_at: now
          )
          counts[:updated] += 1
        else
          counts[:skipped] += 1
        end
      else
        existing[key] = nil
        inserts << norm.merge(account_id: @account.id, active: true, position: 0,
                              created_by_user_id: @user.id, updated_by_user_id: @user.id,
                              created_at: now, updated_at: now)
        counts[:imported] += 1
      end
    end

    def insert_batch!(inserts)
      inserts.each_slice(500) { |batch| Omni::Faq.insert_all!(batch) }
    end
  end
end
