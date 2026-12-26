# frozen_string_literal: true

module Omni
  class Campaign < ApplicationRecord
    self.table_name = 'omni.campaigns'

    STATUSES = %w[scheduled running paused completed cancelled failed].freeze
    CATEGORIES = %w[MARKETING UTILITY].freeze
    PARAMETER_FORMATS = %w[positional named].freeze
    PAUSE_REASONS = %w[
      policy_violation
      account_review
      workspace_suspended
      daily_limit
      rate_limited
      template_not_approved
      quality
      spam_limit
      channel_disconnected
      billing
      token_invalid
      account_restricted
      portfolio_pacing
      utility_restricted
      parameter_error
      marketing_api
      many_refusals
    ].freeze
    SKIP_REASONS = %w[
      invalid
      duplicate
      opted_out
      param_invalid
      no_consent
      frequency_cap
      cooldown
    ].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :channel_config, class_name: 'Omni::ChannelConfig'
    belongs_to :inbox, class_name: '::Inbox'
    belongs_to :creator, class_name: '::User', foreign_key: :created_by, optional: true
    has_many :recipients, class_name: 'Omni::CampaignRecipient', foreign_key: :campaign_id, dependent: :destroy

    validates :name, presence: true, length: { maximum: 255 }
    validates :template_name, :template_language, :idempotency_key, presence: true
    validates :template_category, inclusion: { in: CATEGORIES }
    validates :parameter_format, inclusion: { in: PARAMETER_FORMATS }
    validates :status, inclusion: { in: STATUSES }
    validates :pause_reason, inclusion: { in: PAUSE_REASONS }, allow_nil: true
    validates :audience_file_name, length: { maximum: 40 }, allow_nil: true
    validates :audience_rows, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :idempotency_key, uniqueness: { scope: :account_id }
    validate :channel_and_inbox_belong_to_account

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :running, -> { where(status: 'running') }

    private

    def channel_and_inbox_belong_to_account
      return if account_id.blank?

      errors.add(:channel_config, 'must belong to the same account') if channel_config && channel_config.account_id != account_id
      errors.add(:inbox, 'must belong to the same account') if inbox && inbox.account_id != account_id
      return unless channel_config && inbox && channel_config.inbox_id != inbox.id

      errors.add(:inbox, 'must match the selected channel')
    end
  end
end
