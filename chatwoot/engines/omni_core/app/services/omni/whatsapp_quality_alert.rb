# frozen_string_literal: true

module Omni
  # Tells the admins that Meta rates a number lower than before: the last days in which a company can act.
  module WhatsappQualityAlert
    COLOURS = { 'YELLOW' => 1, 'RED' => 2 }.freeze
    STATUSES = %w[FLAGGED RESTRICTED BANNED].freeze
    # Two readings at the same moment both see the old colour.
    REPEAT = 10.minutes.to_i

    def self.call(channel, before, after)
      before, after = [before, after].map { |health| reading(health) }
      return unless worse?(before, after)

      config = Omni::ChannelConfig.find_by(inbox_id: channel.inbox&.id)
      return unless config && ::Redis::Alfred.set("omni:wa:quality:#{channel.id}:#{after.join(':')}", '1', nx: true, ex: REPEAT)

      Omni::AuditLog.record!(
        action: 'whatsapp.quality_dropped', account_id: config.account_id, target_type: 'Omni::ChannelConfig', target_id: config.id,
        metadata: { channel: config.inbox.name, quality_rating: after.first, status: after.last }.compact
      )
    end

    def self.reading(health)
      quality, status = health.to_h.with_indifferent_access.values_at(:quality_rating, :status).map { |value| value.to_s.upcase }
      [quality.presence, (status if STATUSES.include?(status))]
    end

    def self.worse?(before, after)
      COLOURS.fetch(after.first, 0) > COLOURS.fetch(before.first, 0) || (after.last.present? && after.last != before.last)
    end
    private_class_method :reading, :worse?
  end
end
