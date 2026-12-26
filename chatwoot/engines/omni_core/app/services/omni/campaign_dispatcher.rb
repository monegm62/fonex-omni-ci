# frozen_string_literal: true

module Omni
  # Sends one SKIP LOCKED batch of <= 50 pending recipients under a per-campaign Redis lock and one of
  # a few sending slots, then queues the next job. Dual token buckets (workspace + number),
  # pre-send opt-out/cooldown checks, and at-most-once delivery semantics.
  class CampaignDispatcher
    include Omni::CampaignDispatchActions
    include Omni::CampaignDispatchRows
    include Omni::CampaignDispatchRuns
    include Omni::CampaignDispatchChecks

    CLAIM_SIZE = 50
    DEFAULT_NUMBER_RATE = 80
    COEXISTENCE_NUMBER_RATE = 20
    MAX_PACE_SLEEP = 0.25
    BUSY_WAIT = 5
    MAX_JOB_SECONDS = 15

    def initialize(campaign_id, adapter: nil, clock: nil)
      @campaign_id = campaign_id
      @adapter = adapter || Omni::WhatsappCloudSendAdapter.new
      @clock = clock
      @lock = Omni::CampaignDispatchLock.new(campaign_id)
    end

    # Uncached: an opt-out or a restriction written a moment ago must be seen (jobs cache queries).
    def call
      outcome = with_campaign_lock { with_slot { ActiveRecord::Base.uncached { send_batch } } }
      follow_up(outcome)
      outcome
    end

    private

    def send_batch
      @campaign = Omni::Campaign.includes(channel_config: { inbox: :channel }).find_by(id: @campaign_id)
      return :missing unless @campaign
      return :stopped unless @campaign.status == 'running' && Omni::CompanyStatus.active?(@campaign.account_id)

      blocked = Omni::CampaignSendGate.blocker(@campaign)
      return pause!(blocked.first) if blocked
      # The rows stay as they are; the watchdog starts the campaign again when the hours end.
      return :quiet if quiet_hours&.covers?

      claimed = claim_batch
      return finalize_when_empty! if claimed.empty?

      outcome = process_batch(claimed)
      return outcome unless outcome == :continue

      ready_rows? ? :continue : finalize_when_empty!
    rescue ActiveRecord::RecordNotFound
      :missing # deleted with its channel while this ran
    end

    def pause!(reason)
      Omni::CampaignOutcomeService.pause_campaign!(@campaign, reason)
      :paused
    end

    def process_batch(claimed)
      channel = @campaign.channel_config.inbox.channel
      ws_bucket, num_bucket = build_buckets(channel)
      @budget = Omni::CampaignPortfolioBudget.new(account_id: @campaign.account_id, channel_config: @campaign.channel_config).seed!
      record_budget_fallback!
      stop_at = Process.clock_gettime(Process::CLOCK_MONOTONIC) + self.class::MAX_JOB_SECONDS
      claimed.each_with_index do |recipient, idx|
        @slot.renew!
        unless @lock.renew! && campaign_still_running? && !quiet_hours&.covers?
          release_remaining!(claimed[idx..])
          return :stopped
        end

        step = send_one(recipient, channel, ws_bucket, num_bucket)
        # A slow pace or a slow Meta gives the worker back; the next job takes the rest.
        next if step == :continue && Process.clock_gettime(Process::CLOCK_MONOTONIC) < stop_at

        release_remaining!(claimed[(idx + 1)..])
        return step
      end
      :continue
    end

    def send_one(recipient, channel, ws_bucket, num_bucket)
      return :continue if drop_store_message?(recipient)
      return mark_suppressed!(recipient, 'contact_blocked', 'blocked') if contact_blocked?(recipient)
      return mark_suppressed!(recipient, 'customer_opted_out', 'opted_out') if opted_out?(recipient)
      return mark_suppressed!(recipient, 'cooldown', 'cooldown') if in_cooldown?(recipient)

      allowed, wait_sec = take_tokens!(ws_bucket, num_bucket)
      unless allowed
        requeue_recipient!(recipient, wait_sec)
        return wait_sec
      end

      request_one(recipient, channel, num_bucket)
    end

    def request_one(recipient, channel, num_bucket)
      identity = recipient.phone_hmac.presence || recipient.bsuid_hmac
      return pause_daily_limit!(recipient) unless @budget.reserve(identity)

      stopped = last_check(recipient, identity)
      return stopped if stopped

      decision = @adapter.send_template(
        channel: channel, recipient: recipient, campaign: @campaign, variables: safe_variables(recipient)
      )
      @budget.release(identity) unless %i[sent held unknown].include?(decision.action)
      stop = Omni::CampaignOutcomeService.track_no_answer!(@campaign, decision.action == :unknown)
      step = handle_decision(recipient, decision, num_bucket)
      release_frequency(recipient) # the row itself counts from here on
      stop ? :paused : step
    end

    # Right before HTTP: the person's cap, a stop that arrived while waiting, then the row itself.
    # nil: send. Anything else is the step to return.
    def last_check(recipient, identity)
      unless reserve_frequency(recipient)
        @budget.release(identity)
        return mark_suppressed!(recipient, 'frequency_cap', 'frequency_cap')
      end
      stopped = opted_out?(recipient)
      return if !stopped && claim_for_request!(recipient)

      @budget.release(identity)
      release_frequency(recipient)
      return mark_suppressed!(recipient, 'customer_opted_out', 'opted_out') if stopped

      release_remaining!([recipient])
      :continue
    end

    def record_budget_fallback!
      return unless @budget.fallback_used? && !@campaign.budget_fallback_used

      @campaign.update_columns(budget_fallback_used: true, updated_at: Time.current)
    end

    # Read once for each job.
    def quiet_hours
      return @quiet_hours if defined?(@quiet_hours)

      @quiet_hours = Omni::QuietHours.for_campaign(@campaign)
    end

    def campaign_still_running?
      Omni::Campaign.where(id: @campaign.id, status: 'running').exists?
    end

    def take_tokens!(ws_bucket, num_bucket)
      allowed, wait_sec = take_token!(ws_bucket)
      return [false, wait_sec] unless allowed

      take_token!(num_bucket)
    end

    # The pace itself is slept (up to 250 ms, or one message's time below 4 a second); a backoff is left to
    # the next job.
    def take_token!(bucket)
      loop do
        allowed, wait_sec = bucket.take!
        return [true, 0.0] if allowed
        return [false, wait_sec] if @clock || wait_sec > @pace_sleep

        Kernel.sleep(wait_sec)
      end
    end

    def build_buckets(channel)
      setting = Omni::WorkspaceSetting.find_by(account_id: @campaign.account_id)
      ws_rate = setting ? setting.resolved_campaign_settings[:max_per_second] : 20
      health = (channel.phone_number_health || {}).stringify_keys
      num_rate = health['is_on_biz_app'] == true ? COEXISTENCE_NUMBER_RATE : DEFAULT_NUMBER_RATE
      pn_id = channel.provider_config['phone_number_id']
      @pace_sleep = [MAX_PACE_SLEEP, 1.0 / [ws_rate, num_rate].min.clamp(1, nil)].max
      [
        Omni::RedisTokenBucket.new(key: "omni:tb:ws:#{@campaign.account_id}", rate: ws_rate, clock: @clock),
        Omni::RedisTokenBucket.new(key: "omni:tb:num:#{pn_id}", rate: num_rate, clock: @clock)
      ]
    end

    def safe_variables(recipient)
      Array(recipient.variables)
    rescue StandardError
      []
    end

    def finalize_when_empty!
      scope = Omni::CampaignRecipient.for_account(@campaign.account_id).where(campaign_id: @campaign.id)
      return :waiting if scope.where(status: %w[pending sending]).exists?

      @campaign.with_lock do
        next :waiting if scope.where(status: %w[pending sending]).exists?

        @campaign.update!(status: 'completed', completed_at: Time.current, pause_reason: nil) if @campaign.status == 'running'
        :completed
      end
    end
  end
end
