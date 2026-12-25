# frozen_string_literal: true

module Omni
  # Mixed into CampaignDispatcher: the lock and slot around one batch, and the job that follows it.
  module CampaignDispatchRuns
    private

    def with_campaign_lock
      return :locked unless @lock.acquire

      begin
        yield
      ensure
        @lock.release
      end
    end

    def with_slot
      account_id, origin = Omni::Campaign.where(id: @campaign_id).pick(:account_id, :origin)
      return :missing unless account_id

      # A store campaign is sent here only to pick up what its own jobs left (the daily limit, a lost job).
      @slot = origin == 'store_event' ? Omni::CampaignDispatchSlot::Unshared : Omni::CampaignDispatchSlot.take(account_id, @campaign_id)
      return :busy unless @slot

      begin
        yield
      ensure
        @slot.release
      end
    end

    def follow_up(outcome)
      return if @clock

      case outcome
      when :continue then Omni::CampaignDispatchJob.follow(@campaign_id)
      when :busy then Omni::CampaignDispatchJob.follow(@campaign_id, wait: self.class::BUSY_WAIT)
      when Numeric then Omni::CampaignDispatchJob.follow(@campaign_id, wait: [outcome, 1.0].max)
      end
    end

    def ready_rows?
      Omni::CampaignRecipient.where(campaign_id: @campaign.id, status: 'pending')
                             .where('next_attempt_at IS NULL OR next_attempt_at <= ?', Time.current)
                             .exists?
    end
  end
end
