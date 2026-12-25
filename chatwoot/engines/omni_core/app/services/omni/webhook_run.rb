# frozen_string_literal: true

module Omni
  # Sends what waits for the webhooks of one company, for a short round: then the company goes to the back
  # of the queue. A busy company gets several rounds side by side (LANES, over all its webhooks together),
  # never every worker, so the others always find one.
  #
  # A receiver that fails is left alone for a growing pause (an hour at most, so that it is found again soon
  # after it recovers). Omni::PublicApiSweepJob pauses it after a day without one success.
  class WebhookRun
    # As in config/sidekiq.yml (capsule omni_webhooks).
    WORKERS = ENV.fetch('OMNI_WEBHOOK_WORKERS', 4).to_i
    LANES = [ENV.fetch('OMNI_WEBHOOK_COMPANY_WORKERS', WORKERS / 2).to_i, 1].max
    ROUND = 20.seconds
    BATCH = 20
    # Longer than a round: only a delivery whose worker died is taken again.
    LEASE = 3.minutes
    LONGEST_PAUSE = 1.hour
    LOOK_AGAIN_EVERY = 1.second

    def initialize(account_id, client: Omni::WebhookClient.new)
      @account_id = account_id
      @client = client
    end

    # => true when more is waiting. Without a free lane there is nothing to do: the rounds that hold them
    # go on until the company has nothing left.
    def call
      lane = Array.new(LANES) { |number| Omni::AiRunLock.new("#{@account_id}:#{number}", namespace: 'webhook') }.find(&:acquire)
      return false unless lane

      begin
        @stop_at = ROUND.from_now
        loop { break unless time_left? && send_batch }
      ensure
        lane.release
      end
      waiting_webhooks.exists?
    end

    # "Send test event": one attempt now, whatever state the webhook is in.
    def test(delivery)
      @endpoint = delivery.endpoint
      return delivery.settle!('failed', error: 'switched_off') unless Omni::WebhookEndpoint.kept.switched_on.exists?(id: @endpoint.id)

      status, error = send_to_receiver(delivery)
      delivery.settle!(error ? 'failed' : 'delivered', error: error, response_status: status, attempts: 1)
      recovered! unless error
    end

    private

    def time_left?
      Time.current < @stop_at
    end

    def waiting_webhooks
      Omni::WebhookEndpoint.sendable.with_due.where(account_id: @account_id)
    end

    # Read again every second: a pause, a removal, a new address, the switch and the state of the company
    # count within that second.
    def sendable?
      return true if @read_at > LOOK_AGAIN_EVERY.ago

      @read_at = Time.current
      current = Omni::WebhookEndpoint.sendable.find_by(id: @endpoint.id)
      @endpoint = current if current
      current.present?
    end

    # => false when nothing is left to take.
    def send_batch
      # Any of the company's webhooks, so that a busy one does not hold up the others.
      @read_at = Time.current
      @endpoint = waiting_webhooks.order(Arel.sql('random()')).first
      batch = @endpoint ? claim : []
      return false if batch.empty?

      share_the_work
      until batch.empty?
        break unless time_left? && sendable?
        break unless attempt(batch.shift)
      end
      Omni::WebhookDelivery.pending.where(id: batch.map(&:id)).update_all(next_attempt_at: Time.current)
      true
    end

    def claim
      Omni::WebhookDelivery.transaction do
        rows = @endpoint.deliveries.due.order(:next_attempt_at).limit(BATCH).lock('FOR UPDATE SKIP LOCKED').to_a
        Omni::WebhookDelivery.where(id: rows.map(&:id)).update_all(next_attempt_at: LEASE.from_now)
        rows
      end
    end

    # Each round starts the next one while there is more to do, until the company has all its lanes.
    def share_the_work
      return if @shared

      @shared = true
      Omni::WebhookDeliveryJob.wake(@account_id) if waiting_webhooks.exists?
    end

    # => false when the receiver did not take it.
    def attempt(delivery)
      return delivery.settle!('failed', error: 'expired') if delivery.expired?

      status, error = send_to_receiver(delivery)
      return failed(delivery, status, error) if error

      delivery.settle!('delivered', response_status: status, attempts: delivery.attempts + 1)
      recovered!
      true
    end

    # => [HTTP status or nil, error code or nil]
    def send_to_receiver(delivery)
      body = delivery.body
      status = @client.post(@endpoint.url, headers: signature_headers(delivery, body), body: body)
      [status, (200..299).cover?(status) ? nil : 'refused']
    rescue Omni::WebhookClient::RefusedError => e
      [nil, e.code]
    rescue Omni::SecretBox::DecryptionError
      [nil, 'unreadable']
    end

    # The Standard Webhooks scheme: id, time and body are signed together, so an old call cannot be sent
    # again under a new time.
    def signature_headers(delivery, body)
      time = Time.now.to_i
      signature = OpenSSL::HMAC.digest('SHA256', @endpoint.signing_key, "#{delivery.event_id}.#{time}.#{body}")
      { 'webhook-id' => delivery.event_id, 'webhook-timestamp' => time, 'webhook-signature' => "v1,#{Base64.strict_encode64(signature)}" }
    end

    def failed(delivery, http_status, error)
      pause = Omni::WebhookDelivery::PAUSES[delivery.attempts] || Omni::WebhookDelivery::PAUSES.last
      result = { attempts: delivery.attempts + 1, response_status: http_status, error: error }
      # Its day would be over before the next attempt.
      if pause.from_now > delivery.expires_at
        delivery.settle!('failed', **result)
      else
        delivery.update!(**result, next_attempt_at: pause.from_now)
      end
      @endpoint.with_lock { leave_alone! }
      false
    end

    def recovered!
      @endpoint.forget_failures! if @endpoint.failures_in_a_row.positive?
    end

    def leave_alone!
      # Another round of the company failed on it at the same moment: that is one failure.
      return if @endpoint.paused_at || @endpoint.retry_at&.future?

      pause = [Omni::WebhookDelivery::PAUSES[@endpoint.failures_in_a_row] || LONGEST_PAUSE, LONGEST_PAUSE].min
      @endpoint.update!(failing_since: @endpoint.failing_since || Time.current, failures_in_a_row: @endpoint.failures_in_a_row + 1,
                        retry_at: pause.from_now)
    end
  end
end
