# frozen_string_literal: true

module Omni
  class ChannelConfig < ApplicationRecord
    self.table_name = 'omni.channel_configs'

    include Omni::ChannelInactivityConcern
    include Omni::ChannelMetaConcern

    encrypts :webhook_verify_token if Chatwoot.encryption_configured?

    KINDS = %w[
      messenger
      facebook_comments
      instagram_dm
      instagram_comments
      whatsapp_cloud
      webchat
      email
    ].freeze

    STATUSES = %w[connected warning disconnected].freeze
    TAG_REGEX = /\A[a-zA-Z0-9_-]+\z/

    DEFAULT_WIDGET_SETTINGS = {
      'appearance' => {
        'primary_color' => '#1B2559',
        'bubble_color' => '#1B2559',
        'header_title' => '',
        'welcome_tagline' => 'We typically reply in a few minutes.',
        'welcome_message' => 'Hello! How can we help you today?',
        'launcher_style' => 'circle',
        'show_powered_by' => true,
        'show_banner' => true
      },
      'position' => {
        'side' => 'left',
        'side_spacing' => 24,
        'bottom_spacing' => 24,
        'z_index' => 9999
      },
      'security' => {
        'allowed_domains' => '',
        'hmac_mandatory' => false
      },
      'advanced' => {
        'enable_attachments' => true,
        'enable_emoji_picker' => true,
        'enable_pre_chat_form' => false,
        'pre_chat_fields' => %w[name email],
        'enable_language_selector' => true,
        'enable_sound' => true,
        'allow_mobile_webview' => true,
        'auto_open_delay_sec' => 0
      }
    }.freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :inbox, class_name: '::Inbox'
    has_many :social_comments, class_name: 'Omni::SocialComment', foreign_key: :channel_config_id, dependent: :destroy

    validates :channel_kind, presence: true, inclusion: { in: KINDS }
    validates :connection_status, presence: true, inclusion: { in: STATUSES }
    validates :inbox_id, uniqueness: true
    validates :tag, presence: true,
                    format: { with: TAG_REGEX, message: 'must only contain letters, numbers, hyphens, or underscores (no spaces)' },
                    uniqueness: { scope: :account_id, case_sensitive: false }
    validate :validate_banner_url

    before_validation :ensure_webhook_verify_token

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    COLOR_KEYS = %w[primary_color bubble_color].freeze
    HEX_COLOR = /\A#\h{6}\z/

    def self.merge_widget_settings(incoming, base: DEFAULT_WIDGET_SETTINGS)
      return {} unless incoming.is_a?(Hash)

      str_incoming = incoming.deep_stringify_keys
      DEFAULT_WIDGET_SETTINGS.each_with_object({}) do |(section, defaults), out|
        existing = base[section].is_a?(Hash) ? base[section] : {}
        patch = str_incoming[section].is_a?(Hash) ? coerce_section_types(str_incoming[section], defaults) : {}
        out[section] = existing.merge(patch)
      end
    end

    def self.coerce_section_types(patch, defaults)
      bool = ActiveModel::Type::Boolean.new
      patch.each_with_object({}) do |(key, val), out|
        default_val = defaults[key]
        # A colour goes into the widget's style sheet as written, so only #RRGGBB is kept.
        next if COLOR_KEYS.include?(key) && !val.to_s.match?(HEX_COLOR)

        out[key] = case default_val
                   when true, false then bool.cast(val)
                   when Integer then val.to_i
                   else val
                   end
      end
    end

    def credentials
      Omni::SecretBox.decrypt_json(encrypted_credentials)
    end

    def credentials=(hash)
      self.encrypted_credentials = hash.present? ? Omni::SecretBox.encrypt_json(hash.to_h.stringify_keys) : nil
    end

    def masked_credentials
      Omni::SecretBox.mask(credentials)
    end

    def resolved_widget_settings
      stored = widget_settings.is_a?(Hash) ? widget_settings : {}
      merged = DEFAULT_WIDGET_SETTINGS.each_with_object({}) do |(section, defaults), out|
        section_val = stored[section].is_a?(Hash) ? stored[section] : {}
        out[section] = defaults.merge(section_val)
      end
      if inbox&.channel.is_a?(::Channel::WebWidget)
        merged['security']['allowed_domains'] = inbox.channel.allowed_domains.to_s
        merged['security']['hmac_mandatory'] = inbox.channel.hmac_mandatory == true
      end
      merged
    end

    def comment_channel?
      %w[facebook_comments instagram_comments].include?(channel_kind)
    end

    private

    def ensure_webhook_verify_token
      self.webhook_verify_token ||= SecureRandom.hex(16)
    end

    def validate_banner_url
      return if banner_url.blank?

      allowed = banner_url.start_with?('https://', 'http://', 'data:image/png;base64,', 'data:image/jpeg;base64,',
                                       'data:image/webp;base64,', '/')
      return if allowed

      errors.add(:banner_url, 'must be an HTTP(S) URL or base64 PNG/JPEG/WebP image')
    end
  end
end
