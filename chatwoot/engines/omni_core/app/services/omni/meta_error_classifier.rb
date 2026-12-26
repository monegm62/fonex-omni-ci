# frozen_string_literal: true

module Omni
  # Single unified classifier for WhatsApp Cloud HTTP responses and failed status webhooks.
  # Decisions: :sent, :held, :retry_bucket, :retry_recipient, :pause, :failed, :unknown.
  # When a code is unknown (or 135000), marks recipient failed and tracks streak threshold
  # (5 consecutive for 135000, 20 consecutive for any other unknown code) to pause with parameter_error.
  module MetaErrorClassifier
    UNKNOWN_STREAK_LIMIT = 20
    GENERIC_135000_STREAK_LIMIT = 5
    MAX_RETRY_ATTEMPTS = 5

    RETRY_BUCKET_CODES = %w[4 80007 130429].freeze
    RETRY_RECIPIENT_CODES = %w[131056].freeze

    PAUSE_MAP = {
      '131048' => { pause_reason: 'spam_limit', resync_templates: false },
      '131031' => { pause_reason: 'account_restricted', resync_templates: false },
      '368' => { pause_reason: 'account_restricted', resync_templates: false },
      '131064' => { pause_reason: 'utility_restricted', resync_templates: false },
      '131042' => { pause_reason: 'billing', resync_templates: false },
      '190' => { pause_reason: 'token_invalid', resync_templates: false },
      '132001' => { pause_reason: 'template_not_approved', resync_templates: true },
      '132015' => { pause_reason: 'template_not_approved', resync_templates: true },
      '132016' => { pause_reason: 'template_not_approved', resync_templates: true },
      '132000' => { pause_reason: 'parameter_error', resync_templates: false },
      '132012' => { pause_reason: 'parameter_error', resync_templates: false },
      '132018' => { pause_reason: 'parameter_error', resync_templates: false },
      '131063' => { pause_reason: 'parameter_error', resync_templates: false },
      # The next four come from the Marketing Messages API only.
      '131055' => { pause_reason: 'template_not_approved', resync_templates: true },
      '134100' => { pause_reason: 'template_not_approved', resync_templates: true },
      '134102' => { pause_reason: 'marketing_api', resync_templates: true }
    }.freeze
    # A new template that has not reached the Marketing Messages API: Meta says to wait ten minutes.
    SYNCING = { code: '134101', wait: 600.0 }.freeze

    FAILED_SIDE_EFFECTS = {
      '131050' => :opt_out,
      '131049' => :cooldown_24h,
      '131066' => :cooldown_24h,
      '130403' => :block_suppress,
      '130472' => :none,
      '131026' => :none,
      '131047' => :none,
      '100' => :none
    }.freeze

    Decision = Struct.new(
      :action, :wamid, :message_status, :error_code, :error_title,
      :pause_reason, :resync_templates, :side_effect, :streak_limit, :unknown_code, :retry_after,
      keyword_init: true
    )

    class << self
      def classify_http(http_status:, body:, timed_out: false)
        return unknown_decision('timeout', 'Request timed out') if timed_out

        parsed = body.is_a?(Hash) ? body.deep_stringify_keys : {}
        unclear = http_status.nil? || (http_status >= 500 && !Omni::WhatsappMarketingRoute.not_ready?(parsed))
        return unknown_decision(http_status.to_s, "HTTP #{http_status}") if unclear
        return classify_success(parsed) if http_status.between?(200, 299)

        err = parsed['error'].is_a?(Hash) ? parsed['error'] : {}
        classify_error_code(err['code'], err['title'].presence || err['message'].presence || "HTTP #{http_status}")
      end

      def classify_webhook_error(error_code:, error_title: nil)
        classify_error_code(error_code, error_title.to_s.presence || 'Delivery failed')
      end

      def classify_error_code(raw_code, title = nil)
        code = raw_code.to_s.strip
        safe_title = sanitize_title(title, code)

        return retry_decision(:retry_bucket, code, safe_title) if RETRY_BUCKET_CODES.include?(code)
        return retry_decision(:retry_recipient, code, safe_title) if RETRY_RECIPIENT_CODES.include?(code)
        return retry_decision(:retry_recipient, code, safe_title, retry_after: SYNCING[:wait]) if code == SYNCING[:code]
        return pause_decision(code, safe_title) if PAUSE_MAP.key?(code)
        return failed_decision(code, safe_title, FAILED_SIDE_EFFECTS[code]) if FAILED_SIDE_EFFECTS.key?(code)
        return streak_failed_decision(code, safe_title, GENERIC_135000_STREAK_LIMIT) if code == '135000'

        streak_failed_decision(code.presence || 'unknown', safe_title, UNKNOWN_STREAK_LIMIT, unknown_code: true)
      end

      private

      def classify_success(parsed)
        first = Array(parsed['messages']).first
        return unknown_decision('missing_wamid', 'Missing message id') unless first.is_a?(Hash) && first['id'].present?

        msg_status = first['message_status'].to_s.downcase.presence
        action = msg_status == 'held_for_quality_assessment' ? :held : :sent
        Decision.new(action: action, wamid: first['id'].to_s, message_status: msg_status || action.to_s)
      end

      def retry_decision(action, code, title, **more)
        Decision.new(action: action, error_code: code, error_title: title, side_effect: :none, **more)
      end

      def pause_decision(code, title)
        cfg = PAUSE_MAP[code]
        Decision.new(
          action: :pause, error_code: code, error_title: title,
          pause_reason: cfg[:pause_reason], resync_templates: cfg[:resync_templates], side_effect: :none
        )
      end

      def failed_decision(code, title, side_effect)
        Decision.new(action: :failed, error_code: code, error_title: title, side_effect: side_effect)
      end

      def streak_failed_decision(code, title, limit, unknown_code: false)
        Decision.new(
          action: :failed, error_code: code, error_title: title,
          side_effect: :none, streak_limit: limit, unknown_code: unknown_code
        )
      end

      def unknown_decision(code, title)
        Decision.new(action: :unknown, error_code: code, error_title: title, side_effect: :none)
      end

      def sanitize_title(title, code)
        text = title.to_s.strip
        return "Meta error #{code}" if text.empty?

        text.gsub(/\+?\d[\d\s\-()]{7,}\d/, '[redacted]').truncate(200)
      end
    end
  end
end
