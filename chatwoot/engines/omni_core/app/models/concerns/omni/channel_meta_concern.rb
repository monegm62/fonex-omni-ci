# frozen_string_literal: true

module Omni
  # The Page or Instagram account behind a Messenger, Instagram or comment channel.
  module ChannelMetaConcern
    extend ActiveSupport::Concern

    KINDS = %w[messenger facebook_comments instagram_dm instagram_comments].freeze
    # A block without an end date is lifted by Meta's own event; this is for one we never heard.
    LONGEST_BLOCK = 7.days
    # The apps of the installation that may send this kind of event. A channel's own app comes first,
    # but a secret typed for another app than its token's must not cost the messages.
    INSTALLATION_SECRETS = {
      'messenger' => %w[FB_APP_SECRET], 'facebook_comments' => %w[FB_APP_SECRET],
      'instagram_dm' => %w[INSTAGRAM_APP_SECRET INSTAGRAM_UNIFIED_APP_SECRET FB_APP_SECRET],
      'instagram_comments' => %w[INSTAGRAM_APP_SECRET INSTAGRAM_UNIFIED_APP_SECRET FB_APP_SECRET]
    }.freeze

    class_methods do
      # Meta checks an address once with the token typed into the app: any of our Meta channels may be meant.
      def meta_verify_token?(token)
        return false if token.blank?

        where(channel_kind: KINDS).find_each.any? do |config|
          ActiveSupport::SecurityUtils.secure_compare(config.webhook_verify_token.to_s, token.to_s)
        end
      end
    end

    def meta_blocked?
      meta_blocked_at.present? && (meta_blocked_until || (meta_blocked_at + LONGEST_BLOCK)).future?
    end

    # Without the secret of any app every webhook of this channel is refused.
    def meta_app_secret_known?
      credentials['app_secret'].present? ||
        INSTALLATION_SECRETS.fetch(channel_kind).any? { |name| GlobalConfigService.load(name, nil).present? }
    end
  end
end
