# frozen_string_literal: true

module Omni
  class ConversationLabel < ApplicationRecord
    self.table_name = 'omni.conversation_labels'

    HEX_COLOR_REGEX = /\A#[0-9A-Fa-f]{6}\z/

    belongs_to :account, class_name: '::Account'

    validates :title, presence: true, length: { maximum: 80 },
                      uniqueness: { scope: :account_id, case_sensitive: false }
    validates :slug, presence: true, uniqueness: { scope: :account_id }
    validates :color, format: { with: HEX_COLOR_REGEX, message: 'must be a valid 6-digit hex color' }

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :ordered, -> { order(:position, :id) }

    before_validation :normalize_fields

    private

    def normalize_fields
      self.title = title.to_s.strip
      self.color = '#1B2559' if color.blank?
      return if slug.present? || title.blank?

      base = title.downcase.gsub(/[^\p{Alnum}_-]+/u, '-').gsub(/\A-+|-+\z/, '')
      base = "label-#{SecureRandom.hex(4)}" if base.blank?
      self.slug = base
    end
  end
end
