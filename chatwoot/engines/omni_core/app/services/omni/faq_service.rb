# frozen_string_literal: true

require 'csv'

module Omni
  # CRUD, pure-Arel title search, language tab counts, and CSV/XLSX export for Omni::Faq ([10]).
  class FaqService
    MAX_EXPORT_ROWS = 10_000
    EXPORT_HEADERS = %w[language title answer category active updated_at].freeze

    def initialize(account:, user:, request: nil)
      @account = account
      @user = user
      @request = request
    end

    def list(language:, query: nil, category: nil, active: nil)
      rel = Omni::Faq.for_account(@account.id).ordered
      rel = rel.where(language: language.to_s.downcase) if language.present?
      rel = rel.where(category: category.to_s) if category.present?
      rel = rel.where(active: ActiveModel::Type::Boolean.new.cast(active)) if !active.nil? && active != ''
      if query.present?
        pattern = "%#{ActiveRecord::Base.sanitize_sql_like(query.to_s.strip)}%"
        tbl = Omni::Faq.arel_table
        rel = rel.where(tbl[:title].matches(pattern).or(tbl[:answer].matches(pattern)))
      end
      rel
    end

    def languages_and_counts
      setting = Omni::WorkspaceSetting.find_by(account_id: @account.id) || Omni::WorkspaceSetting.new(account_id: @account.id)
      configured = Array(setting.resolved_language_settings[:supported_locales]).map(&:to_s)
      counts = Omni::Faq.for_account(@account.id).group(:language).count
      langs = (%w[en ar] + configured + counts.keys).uniq
      [langs, langs.index_with { |l| counts[l] || 0 }]
    end

    def create!(params)
      faq = Omni::Faq.create!(
        account: @account,
        language: params[:language].presence || 'en',
        title: params[:title],
        answer: params[:answer],
        category: params[:category].to_s,
        position: params[:position].to_i,
        active: params.key?(:active) ? ActiveModel::Type::Boolean.new.cast(params[:active]) : true,
        created_by_user_id: @user.id,
        updated_by_user_id: @user.id
      )
      record_audit!('faq.created', faq.id, { language: faq.language, title: faq.title })
      faq
    end

    def update!(faq, params)
      updates = { updated_by_user_id: @user.id }
      %i[language title answer category].each { |k| updates[k] = params[k] if params.key?(k) }
      updates[:position] = params[:position].to_i if params.key?(:position)
      updates[:active] = ActiveModel::Type::Boolean.new.cast(params[:active]) if params.key?(:active)
      faq.update!(updates)
      record_audit!('faq.updated', faq.id, { language: faq.language, title: faq.title })
      faq.reload
    end

    def destroy!(faq)
      fid = faq.id
      meta = { language: faq.language, title: faq.title }
      faq.destroy!
      record_audit!('faq.deleted', fid, meta)
    end

    def export(language:, query: nil, format: 'csv')
      rel = list(language: language, query: query)
      total = rel.count
      truncated = total > MAX_EXPORT_ROWS
      rows = rel.limit(MAX_EXPORT_ROWS).map do |f|
        [f.language, f.title, f.answer, f.category, f.active?, f.updated_at.iso8601]
      end
      fmt = format.to_s.downcase == 'xlsx' ? 'xlsx' : 'csv'
      build_export(fmt, rows, total, truncated)
    end

    def serialize(faq)
      {
        id: faq.id, language: faq.language, title: faq.title, answer: faq.answer,
        category: faq.category, position: faq.position, active: faq.active?,
        created_at: faq.created_at.iso8601, updated_at: faq.updated_at.iso8601
      }
    end

    private

    def build_export(fmt, rows, total, truncated)
      stamp = Time.current.strftime('%Y%m%d-%H%M%S')
      if fmt == 'xlsx'
        content = Omni::SimpleXlsxWriter.build(headers: EXPORT_HEADERS, rows: rows, sheet_name: 'FAQs')
        { content: content, content_type: Omni::SimpleXlsxWriter::CONTENT_TYPE, filename: "faqs-#{stamp}.xlsx",
          total: total, exported: rows.size, truncated: truncated, limit: MAX_EXPORT_ROWS }
      else
        csv_data = Omni::InboxExportService::CSV_UTF8_BOM + CSV.generate(headers: true) do |csv|
          csv << EXPORT_HEADERS
          rows.each { |r| csv << r.map { |c| Omni::InboxExportService.neutralize_csv_cell(c) } }
        end
        { content: csv_data, content_type: 'text/csv; charset=utf-8', filename: "faqs-#{stamp}.csv",
          total: total, exported: rows.size, truncated: truncated, limit: MAX_EXPORT_ROWS }
      end
    end

    def record_audit!(action, faq_id, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Omni::Faq', target_id: faq_id, metadata: metadata, request: @request
      )
    end
  end
end
