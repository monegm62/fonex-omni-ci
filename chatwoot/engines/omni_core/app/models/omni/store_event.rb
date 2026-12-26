# frozen_string_literal: true

module Omni
  # One event received from a store. The customer's data is encrypted; the row is deleted after 30 days.
  class StoreEvent < ApplicationRecord
    self.table_name = 'omni.store_events'

    KEEP = 30.days
    DELETE_BATCH = 5_000
    # A later stage of an order makes an earlier message wrong.
    STAGES = { 'order_placed' => 1, 'order_shipped' => 2, 'order_delivered' => 3, 'order_cancelled' => 4 }.freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :store_connection, class_name: 'Omni::StoreConnection'
    belongs_to :recipient, class_name: 'Omni::CampaignRecipient', optional: true

    def data
      encrypted_payload.present? ? Omni::SecretBox.decrypt_json(encrypted_payload) : {}
    end

    # Keeps the hashes used for matching in step with the data.
    def data=(value)
      self.encrypted_payload = Omni::SecretBox.encrypt_json(value)
      self.phone_hmac = Omni::PhoneHmac.for_phone(value['phone'])
      # for_bsuid is the plain keyed hash; the prefix keeps e-mails apart from real ids.
      self.email_hmac = (Omni::PhoneHmac.for_bsuid("email:#{value['email'].strip.downcase}") if value['email'].present?)
    end

    def skip!(why)
      update!(status: 'skipped', reason: why)
    end

    def campaign = recipient&.campaign

    # Quiet hours hold it. false: they did already, until the same moment.
    def hold!(from, till)
      return false if held_since && due_at == till

      update!(held_since: held_since || from, due_at: till)
    end

    def release_hold!
      return unless held_since&.past?

      update!(held_seconds: held_for, held_since: nil)
    end

    # Seconds quiet hours have held it so far.
    def held_for
      held_seconds + (held_since ? [Time.current - held_since, 0].max.to_i : 0)
    end

    # The messages of a workspace's store events that have not left yet.
    def self.waiting_recipients(account_id)
      open = Omni::Campaign.where(account_id: account_id, status: %w[running paused], origin: 'store_event')
      Omni::CampaignRecipient.where(campaign_id: open.select(:id), status: 'pending').select(:id)
    end

    # An event whose job keeps failing is given up, so it is not queued for ever.
    def self.note_failure!(id)
      scope = where(id: id, status: %w[received waiting])
      scope.update_all(['failures = failures + 1, updated_at = ?', Time.current])
      scope.where(failures: Omni::StoreEvents::Limits::MAX_FAILURES..)
           .update_all(status: 'failed', reason: 'error', updated_at: Time.current)
    end

    # Removes what names the customer, here and on the queued or sent message.
    def self.forget!(scope)
      Omni::CampaignRecipient.where(id: scope.where.not(recipient_id: nil).select(:recipient_id))
                             .update_all(phone_e164: nil, encrypted_variables: nil, updated_at: Time.current)
    end

    # Deletes old rows a batch at a time, so no statement holds the table for long.
    def self.delete_older_than!(age, batches:)
      batches.times do
        ids = where(created_at: ..age.ago).order(:created_at).limit(DELETE_BATCH).pluck(:id)
        break if ids.empty?

        forget!(where(id: ids))
        where(id: ids).delete_all
      end
    end
  end
end
