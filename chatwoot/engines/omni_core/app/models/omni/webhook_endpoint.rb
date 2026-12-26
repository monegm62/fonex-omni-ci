# frozen_string_literal: true

module Omni
  # An address outside the product that hears what happens in one workspace.
  class WebhookEndpoint < ApplicationRecord
    self.table_name = 'omni.webhook_endpoints'

    EVENTS = %w[
      conversation.created conversation.assigned conversation.resolved message.created
      contact.created contact.updated ticket.created ticket.updated survey.answered
    ].freeze
    MAX_PER_WORKSPACE = 10
    SECRET_PREFIX = 'whsec_'

    belongs_to :account, class_name: '::Account'
    has_many :deliveries, class_name: 'Omni::WebhookDelivery', dependent: :delete_all, inverse_of: :endpoint

    before_validation do
      self.url = url.to_s.strip
      self.events = Array(events).map(&:to_s).uniq
    end

    validates :url, presence: true, length: { maximum: 2000 }
    validates :events, presence: true
    validate { errors.add(:events, 'are not known') if (events - EVENTS).any? }

    # A removed webhook stays until its log is deleted in small parts (Omni::PublicApiSweepJob).
    scope :kept, -> { where(removed_at: nil) }
    scope :for_account, ->(account_id) { kept.where(account_id: account_id) }
    # The switch is On and the company is active.
    scope :switched_on, -> { where(account_id: Omni::PublicApi.open_settings.select(:account_id)) }
    scope :active, -> { kept.where(paused_at: nil).switched_on }
    # Not between two attempts at a receiver that did not answer.
    scope :sendable, -> { active.where('omni.webhook_endpoints.retry_at IS NULL OR omni.webhook_endpoints.retry_at <= ?', Time.current) }

    scope :with_due, -> { where(Omni::WebhookDelivery.due.where('webhook_endpoint_id = omni.webhook_endpoints.id').arel.exists) }

    # Runs for every message of the product: index lookups in small tables, and nothing at all that grows
    # with the number of messages.
    def self.listening(account_id, event)
      active.where(account_id: account_id).where('? = ANY(omni.webhook_endpoints.events)', event)
    end

    # A new signing secret, shown once. The one before stops at once.
    def new_secret
      raw = SECRET_PREFIX + Base64.strict_encode64(SecureRandom.bytes(32))
      self.secret_encrypted = Omni::SecretBox.encrypt_string(raw)
      raw
    end

    def signing_key
      Base64.strict_decode64(Omni::SecretBox.decrypt_string(secret_encrypted).delete_prefix(SECRET_PREFIX))
    end

    # The part of the address that may be written to the audit log: a path or a query can hold a secret.
    def host
      URI.parse(url).host
    rescue URI::InvalidURIError
      nil
    end

    def pause!(reason)
      update!(paused_at: Time.current, pause_reason: reason, retry_at: nil)
      Omni::WebhookAbandonJob.perform_later(id, 'webhook_paused')
    end

    def resume!
      update!(paused_at: nil, pause_reason: nil)
      forget_failures!
    end

    def forget_failures!
      update!(failures_in_a_row: 0, failing_since: nil, retry_at: nil)
    end

    def remove!
      update!(removed_at: Time.current)
      Omni::WebhookAbandonJob.perform_later(id, 'webhook_removed')
    end
  end
end
