# frozen_string_literal: true

module Omni
  class HelpArticle < ApplicationRecord
    self.table_name = 'omni.help_articles'

    LANGUAGES = %w[en ar].freeze
    AUDIENCES = %w[internal public].freeze
    STATUSES = %w[draft published].freeze
    MAX_BODY = 200_000
    KEPT_VERSIONS = 30

    belongs_to :category, class_name: 'Omni::HelpCategory', optional: true
    belongs_to :created_by_user, class_name: '::User', optional: true
    belongs_to :updated_by_user, class_name: '::User', optional: true
    has_many :versions, class_name: 'Omni::HelpArticleVersion', foreign_key: :article_id, inverse_of: false, dependent: nil

    before_validation :clean_fields
    validates :title, presence: true, length: { maximum: 200 }
    validates :body_html, length: { maximum: MAX_BODY }
    validates :language, inclusion: { in: LANGUAGES }
    validates :language, uniqueness: { scope: %i[account_id translation_group] }
    validates :audience, inclusion: { in: AUDIENCES }
    validates :status, inclusion: { in: STATUSES }
    validate :category_of_the_workspace

    after_update :keep_previous_version
    after_commit :tell_ai

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :published, -> { where(status: 'published') }
    # What a customer, and an AI that answers customers, may read.
    scope :for_customers, -> { published.where(audience: 'public') }

    # Every word, by its beginning, over the full-text index: no body is scanned.
    def self.search(query)
      words = Omni::ArabicNormalizer.normalize(query).scan(/[\p{L}\p{M}\p{N}]+/).first(8)
      return none if words.empty?

      where("to_tsvector('simple', search_text) @@ to_tsquery('simple', ?)", words.map { |word| "#{word}:*" }.join(' & '))
    end

    def for_customers?
      status == 'published' && audience == 'public'
    end

    def translations
      self.class.for_account(account_id).where(translation_group: translation_group).where.not(id: id)
    end

    private

    def clean_fields
      self.translation_group ||= SecureRandom.uuid
      self.title = title.to_s.squish
      self.body_html = Omni::HelpHtml.clean(body_html, account_id)
      self.body_text = Omni::HelpHtml.text(body_html)
      self.search_text = Omni::ArabicNormalizer.normalize("#{title}\n#{body_text}")
    end

    def category_of_the_workspace
      return if category_id.blank? || Omni::HelpCategory.for_account(account_id).exists?(category_id)

      errors.add(:category_id, 'is not a category of this workspace')
    end

    def keep_previous_version
      return unless saved_change_to_title? || saved_change_to_body_html?

      Omni::HelpArticleVersion.create!(
        account_id: account_id, article_id: id, title: attribute_before_last_save(:title),
        body_html: attribute_before_last_save(:body_html), user_id: attribute_before_last_save(:updated_by_user_id),
        created_at: attribute_before_last_save(:updated_at)
      )
      old = versions.order(id: :desc).offset(KEPT_VERSIONS)
      Omni::HelpArticleVersion.where(id: old.map(&:id)).delete_all
    end

    # An article that leaves the customers' side must leave the AI's knowledge too.
    def tell_ai
      was_status = previously_new_record? ? nil : attribute_before_last_save(:status)
      was_audience = previously_new_record? ? nil : attribute_before_last_save(:audience)
      return unless for_customers? || (was_status == 'published' && was_audience == 'public')

      Omni::HelpAiSyncJob.perform_later(account_id)
    end
  end
end
