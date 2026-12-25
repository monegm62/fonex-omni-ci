# frozen_string_literal: true

module Omni
  # Every change CampaignDispatcher makes to a recipient row's ownership: claim, take for one request,
  # settle with the answer, give back. Each is conditional, so a row that moved meanwhile stays as it is.
  module CampaignDispatchRows
    private

    def claimable = Omni::CampaignRecipient

    def claim_batch
      now = Time.current
      ids = Omni::CampaignRecipient.transaction do
        rows = claimable
               .for_account(@campaign.account_id)
               .where(campaign_id: @campaign.id, status: 'pending')
               .where('next_attempt_at IS NULL OR next_attempt_at <= ?', now)
               .order(:id)
               .limit(self.class::CLAIM_SIZE)
               .lock('FOR UPDATE SKIP LOCKED')
               .to_a
        next [] if rows.empty?

        selected = rows.map(&:id)
        Omni::CampaignRecipient.where(id: selected).update_all(status: 'sending', claimed_at: now, updated_at: now)
        selected
      end
      return [] if ids.empty?

      Omni::CampaignRecipient.where(id: ids).order(:id).to_a
    end

    # The last look before HTTP, in one statement: the row is still ours, was not erased, cancelled or
    # given up on by the watchdog, and the campaign still runs. Only this counts as an attempt.
    def claim_for_request!(recipient)
      now = Time.current
      taken = Omni::CampaignRecipient
              .where(id: recipient.id, status: 'sending', claimed_at: recipient.claimed_at)
              .where(campaign_id: Omni::Campaign.running.where(id: @campaign.id).select(:id))
              .where('phone_e164 IS NOT NULL OR bsuid_hmac IS NOT NULL')
              .update_all(['claimed_at = ?, attempts = attempts + 1, updated_at = ?', now, now])
      return false if taken.zero?

      recipient.reload
      true
    end

    # Writes the HTTP answer unless a status webhook got there first. with_lock reloads the row.
    def settle!(recipient, attrs)
      recipient.with_lock do
        next false unless %w[sending unknown].include?(recipient.status)

        recipient.update!(attrs)
      end
    rescue ActiveRecord::RecordNotFound
      false # erased while the request was out
    end

    def requeue_recipient!(recipient, wait_sec)
      next_at = wait_sec.to_f.positive? ? Time.current + wait_sec.to_f : nil
      release_rows!([recipient.id], next_attempt_at: next_at)
    end

    def release_remaining!(rows)
      release_rows!(Array(rows).map(&:id))
    end

    # Unsent rows go back to the queue, or are cancelled with their campaign.
    def release_rows!(ids, next_attempt_at: nil)
      return if ids.empty?

      cancelled = Omni::Campaign.where(id: @campaign.id, status: 'cancelled').exists?
      Omni::CampaignRecipient.where(id: ids, status: 'sending')
                             .update_all(status: cancelled ? 'cancelled' : 'pending', claimed_at: nil,
                                         next_attempt_at: next_attempt_at, updated_at: Time.current)
    end
  end
end
