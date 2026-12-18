# frozen_string_literal: true

module Omni
  class Faq < ApplicationRecord
    self.table_name = 'omni.faqs'

    LANGUAGE_CODE_REGEX = /\A[a-z]{2}(?:-[A-Z]{2})?\z/

    belongs_to :account, class_name: '::Account'
    belongs_to :created_by_user, class_name: '::User', optional: true
    belongs_to :updated_by_user, class_name: '::User', optional: true

    before_validation :normalize_fields

    validates :language, presence: true, format: { with: LANGUAGE_CODE_REGEX }
    validates :title, presence: true, length: { maximum: 300 }
    validates :answer, presence: true, length: { maximum: 10_000 }
    validates :category, length: { maximum: 120 }
    validate :unique_title_per_language

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :ordered, -> { order(position: :asc, created_at: :desc, id: :desc) }

    private

    def normalize_fields
      self.language = language.to_s.strip.downcase.presence || 'en'
      self.title = title.to_s.strip
      self.answer = answer.to_s.strip
      self.category = category.to_s.strip
    end

    def unique_title_per_language
      return if account_id.blank? || language.blank? || title.blank?

      tbl = self.class.arel_table
      rel = self.class.for_account(account_id).where(language: language)
                .where(tbl[:title].lower.eq(title.downcase))
      rel = rel.where.not(id: id) if persisted?
      errors.add(:title, 'already exists for this language') if rel.exists?
    end
  end
end
