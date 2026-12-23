# frozen_string_literal: true

module Omni
  # B6: the inactivity settings of a channel. Saved as one whole form.
  module ChannelInactivityConcern
    extend ActiveSupport::Concern

    # The channels with a live customer on the other side; email and comments have none.
    KINDS = %w[webchat messenger instagram_dm whatsapp_cloud].freeze
    MINUTES = (1..1440)
    # Instagram's limit, the shortest of the channels.
    MAX_TEXT = 1000

    included do
      validate :validate_inactivity, if: :will_save_change_to_inactivity_settings?
    end

    class_methods do
      # `enabled_at` keeps the sweep away from conversations that went quiet before the switch, or
      # before a delay was changed: a shorter one must not catch them all at once.
      def inactivity_from(incoming, current)
        input = incoming.to_h.stringify_keys
        enabled = ActiveModel::Type::Boolean.new.cast(input['enabled']) == true
        delays = %w[warning_after_minutes close_after_minutes].index_with { |key| minutes(input[key]) }
        unchanged = current['enabled'] && delays.all? { |key, value| current[key] == value }
        since = (current['enabled_at'] if unchanged) || Time.current.utc.iso8601(6)
        {
          'enabled' => enabled,
          'warning_text' => input['warning_text'].to_s.strip,
          'closing_text' => input['closing_text'].to_s.strip,
          'enabled_at' => (since if enabled)
        }.merge(delays).compact
      end

      # Anything that is not a whole number stays as it is, for the validation to refuse.
      def minutes(value)
        value.blank? ? nil : Integer(value.to_s, 10, exception: false) || value
      end
    end

    def inactivity_capable?
      KINDS.include?(channel_kind)
    end

    private

    def validate_inactivity
      settings = inactivity_settings
      return if settings.blank?
      return errors.add(:inactivity_settings, 'are not available on this channel') unless inactivity_capable?

      errors.add(:inactivity_settings, 'texts are too long') if texts_too_long?(settings)
      errors.add(:inactivity_settings, 'delays must be 1 to 1440 minutes') unless valid_delays?(settings)
    end

    def texts_too_long?(settings)
      settings.values_at('warning_text', 'closing_text').any? { |text| text.to_s.length > MAX_TEXT }
    end

    def valid_delays?(settings)
      close = settings['close_after_minutes']
      warning = settings['warning_after_minutes']
      return false if settings['enabled'] && close.nil?
      return false if warning.nil? && settings['warning_text'].present?

      [close, warning].compact.all? { |value| value.is_a?(Integer) && MINUTES.cover?(value) }
    end
  end
end
