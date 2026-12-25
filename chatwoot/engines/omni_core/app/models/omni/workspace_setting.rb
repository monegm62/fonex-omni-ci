# frozen_string_literal: true

module Omni
  class WorkspaceSetting < ApplicationRecord
    include Omni::WorkspaceCampaignSettingsConcern
    include Omni::WorkspaceBusinessInfoConcern
    include Omni::WorkspaceQualitySettingsConcern
    include Omni::WorkspaceFeatureSwitchesConcern
    self.table_name = 'omni.workspace_settings'

    before_validation(on: :create) { self.timezone = Omni::WorkingHours.default_timezone if timezone.nil? }

    HEX_COLOR_REGEX = /\A#[0-9A-Fa-f]{6}\z/
    DEFAULT_NOT_READY_WARNING_MIN = 45
    DEFAULT_NOT_READY_EXCEEDED_MIN = 60
    DEFAULT_CSAT_GOAL_PCT = 80
    SUPPORTED_LOCALE_OPTIONS = %w[en ar fr es de tr].freeze
    # Per-workspace On/Off switches (wayfinder #18): Off unless an Admin turns them on in
    # Livechat settings; omni-ai reads them through the internal API. What each switch turns
    # on is built elsewhere.
    # Mask card numbers (wayfinder #28) is a sub-switch of Mask personal data,
    # independent of it, and On by default (cards are sensitive data).
    AI_SWITCHES = %i[agent_assist_enabled voice_note_transcription_enabled mask_personal_data_enabled
                     mask_card_numbers_enabled web_search_enabled auto_web_search_enabled
                     customer_sentiment_enabled ai_evaluation_enabled writing_assistant_enabled].freeze

    ALLOWED_BRANDING_KEYS = %w[
      product_name
      primary_color
      primary_dark_color
      accent_color
      logo_url
      workspace_logo_url
      workspace_website
    ].freeze

    DEFAULT_BRANDING = {
      'product_name' => 'Fonex Omni',
      'primary_color' => '#1B2559',
      'primary_dark_color' => '#131B45',
      'accent_color' => '#FFC531',
      'logo_url' => nil,
      'workspace_logo_url' => nil,
      'workspace_website' => nil
    }.freeze

    DEFAULT_AUTO_REPLY_TEXTS = {
      'en' => {
        'welcome' => 'Hello! Welcome to our support desk. How can we help you today?',
        'out_of_hours' => 'We are currently outside business hours. Please leave a message and we will get back to you.',
        'queue_wait' => 'All agents are currently busy. You are in the queue and will be connected shortly.',
        'handover' => 'Transferring your conversation to a support specialist.',
        'resolved' => 'This conversation has been marked as resolved. Feel free to reach out anytime.'
      },
      'ar' => {
        'welcome' => 'مرحباً بك في خدمة العملاء! كيف يمكننا مساعدتك اليوم؟',
        'out_of_hours' => 'نحن حالياً خارج ساعات العمل الرسمية. اترك رسالتك وسنعاود التواصل معك قريباً.',
        'queue_wait' => 'جميع الوكلاء مشغولون حالياً. أنت في قائمة الانتظار وسيتم الرد عليك قريباً.',
        'handover' => 'جاري تحويل محادثتك إلى أحد ممثلي خدمة العملاء.',
        'resolved' => 'تم إغلاق هذه المحادثة. يمكنك التواصل معنا مجدداً في أي وقت.'
      }
    }.freeze

    belongs_to :account, class_name: '::Account'

    validates :account_id, uniqueness: true
    validates :default_locale, inclusion: { in: SUPPORTED_LOCALE_OPTIONS }
    validates :agent_disconnect_timeout_sec, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :livechat_history_duration_min, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :default_handover_timeout_sec, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :not_ready_warning_min, numericality: { only_integer: true, greater_than_or_equal_to: 0 },
                                      if: -> { has_attribute?(:not_ready_warning_min) }
    validates :not_ready_exceeded_min, numericality: { only_integer: true, greater_than_or_equal_to: 0 },
                                       if: -> { has_attribute?(:not_ready_exceeded_min) }
    validates :csat_goal_pct, numericality: { only_integer: true, greater_than_or_equal_to: 1,
                                              less_than_or_equal_to: 100 },
                              if: -> { has_attribute?(:csat_goal_pct) }
    validate :validate_not_ready_thresholds, :validate_branding_colors, :validate_supported_locales, :validate_timezone

    def self.find_by_sales_api_key(raw_key)
      key = raw_key.to_s.strip
      return nil if key.blank?

      digest = Digest::SHA256.hexdigest(key)
      record = find_by(sales_api_key_digest: digest)
      return nil unless record && ActiveSupport::SecurityUtils.secure_compare(record.sales_api_key_digest, digest)

      record
    end

    def generate_sales_api_key!
      raw_key = "omni_sk_#{SecureRandom.hex(24)}"
      update!(
        sales_api_key_digest: Digest::SHA256.hexdigest(raw_key),
        sales_api_key_prefix: raw_key[0, 14]
      )
      raw_key
    end

    def resolved_branding
      DEFAULT_BRANDING.merge((branding || {}).slice(*ALLOWED_BRANDING_KEYS))
    end

    def resolved_supported_locales
      list = Array(supported_locales).map(&:to_s).select { |loc| SUPPORTED_LOCALE_OPTIONS.include?(loc) }.uniq
      list.empty? ? %w[en ar] : list
    end

    def resolved_auto_reply_texts
      stored = auto_reply_texts.is_a?(Hash) ? auto_reply_texts : {}
      resolved_supported_locales.each_with_object({}) do |locale, out|
        defaults = DEFAULT_AUTO_REPLY_TEXTS[locale] || DEFAULT_AUTO_REPLY_TEXTS['en']
        custom = stored[locale].is_a?(Hash) ? stored[locale] : {}
        out[locale] = defaults.merge(custom.slice(*defaults.keys))
      end
    end

    def resolved_language_settings
      {
        supported_locales: resolved_supported_locales,
        default_locale: default_locale.presence || 'en',
        allow_user_language_choice: allow_user_language_choice != false,
        auto_reply_texts: resolved_auto_reply_texts,
        available_locales: SUPPORTED_LOCALE_OPTIONS
      }
    end

    # Not Ready adherence thresholds (work order R7 B6): a shift is
    # Within Limit at <= warning_min total Not Ready minutes, Warning
    # up to exceeded_min, Exceeded above it. Defaults apply when the
    # workspace has no setting row (or the columns are not migrated yet).
    def resolved_not_ready_thresholds
      {
        warning_min: threshold_value(:not_ready_warning_min, DEFAULT_NOT_READY_WARNING_MIN),
        exceeded_min: threshold_value(:not_ready_exceeded_min, DEFAULT_NOT_READY_EXCEEDED_MIN)
      }
    end

    # CSAT goal line percentage (work order R7 C7); default 80 when the
    # workspace has no setting row (or the column is not migrated yet).
    def resolved_csat_goal_pct
      threshold_value(:csat_goal_pct, DEFAULT_CSAT_GOAL_PCT)
    end

    # Each switch's default when the columns are not migrated yet: Off, but Mask
    # card numbers On; a new row takes the same defaults from the columns.
    def resolved_ai_switches = AI_SWITCHES.index_with { |key| has_attribute?(key) ? self[key] == true : key == :mask_card_numbers_enabled }

    def resolved_livechat_settings
      { agent_disconnect_timeout_sec: agent_disconnect_timeout_sec.to_i, livechat_history_duration_min: livechat_history_duration_min.to_i,
        show_metadata: show_metadata == true, show_aggregated_sessions: show_aggregated_sessions == true,
        show_all_filters: show_all_filters != false, filter_by_assigned_workgroup: filter_by_assigned_workgroup == true,
        default_handover_timeout_sec: default_handover_timeout_sec.to_i,
        web_search_allowed_domains: resolved_web_search_allowed_domains }.merge(resolved_admin_switches, resolved_ai_switches)
    end

    private

    def threshold_value(column, default)
      return default unless has_attribute?(column)

      value = self[column]
      value.nil? ? default : value.to_i
    end

    def validate_not_ready_thresholds
      return unless has_attribute?(:not_ready_warning_min) && has_attribute?(:not_ready_exceeded_min)
      return if not_ready_warning_min.nil? || not_ready_exceeded_min.nil?
      return if not_ready_warning_min < not_ready_exceeded_min

      errors.add(:not_ready_warning_min, 'must be less than not_ready_exceeded_min')
    end

    def validate_branding_colors
      return unless branding.is_a?(Hash)

      %w[primary_color primary_dark_color accent_color].each do |key|
        val = branding[key]
        next if val.blank?
        next if HEX_COLOR_REGEX.match?(val.to_s)

        errors.add(:branding, "#{key} must be a valid 6-digit hex color")
      end
    end

    def validate_supported_locales
      locales = Array(supported_locales).map(&:to_s).uniq
      if locales.empty?
        errors.add(:supported_locales, 'must include at least one language')
        return
      end

      invalid = locales - SUPPORTED_LOCALE_OPTIONS
      errors.add(:supported_locales, "contains unsupported locales: #{invalid.join(', ')}") if invalid.any?
      return if locales.include?(default_locale.to_s)

      errors.add(:default_locale, 'must be included in supported_locales')
    end

    def validate_timezone
      if timezone.blank?
        errors.add(:timezone, 'must be a valid IANA timezone identifier')
        return
      end

      TZInfo::Timezone.get(timezone)
    rescue TZInfo::InvalidTimezoneIdentifier
      errors.add(:timezone, 'must be a valid IANA timezone identifier')
    end
  end
end
