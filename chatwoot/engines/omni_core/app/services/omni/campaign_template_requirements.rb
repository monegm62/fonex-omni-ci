# frozen_string_literal: true

module Omni
  # What a campaign must carry for its template's header and buttons. Meta rejects every message otherwise,
  # so it is refused before anything is queued.
  module CampaignTemplateRequirements
    MEDIA = %w[IMAGE VIDEO DOCUMENT].freeze
    # Each needs a parameter that a campaign has no field for.
    UNSUPPORTED_BUTTONS = %w[COPY_CODE FLOW MPM OTP].freeze
    UNSUPPORTED_COMPONENTS = %w[CAROUSEL LIMITED_TIME_OFFER].freeze

    class << self
      # [code, message] when the template cannot be sent with these values, else nil.
      # tpl_meta: Omni::WhatsappTemplateSerializer's view of the template.
      def problem(tpl_meta, params)
        unsupported(tpl_meta) || header(tpl_meta[:header], params) || button(tpl_meta[:buttons], params)
      end

      private

      def unsupported(tpl_meta)
        format = tpl_meta.dig(:header, :format)
        return unless (format && format != 'TEXT' && MEDIA.exclude?(format)) ||
                      tpl_meta[:components].any? { |c| UNSUPPORTED_COMPONENTS.include?(c['type'].to_s.upcase) } ||
                      tpl_meta[:buttons].any? { |b| UNSUPPORTED_BUTTONS.include?(b[:type]) } ||
                      tpl_meta[:buttons].count { |b| b[:url_has_variable] } > 1

        ['template_unsupported', 'This template cannot be sent from a campaign']
      end

      def header(header, params)
        media = header && MEDIA.include?(header[:format])
        return media_header(params) if media
        return unexpected('header_media_url') if params['header_media_url'].present? || params['header_media_id'].present?
        return text_header(params['header_text']) if header && header[:has_variable]

        unexpected('header_text') if params['header_text'].present?
      end

      def media_header(params)
        return unexpected('header_text') if params['header_text'].present?
        return if params['header_media_id'].present?

        url = params['header_media_url'].to_s
        return missing('header_media_url') if url.blank?

        invalid('header_media_url') unless url.match?(%r{\Ahttps://\S+\z})
      end

      def text_header(value)
        return missing('header_text') if value.to_s.strip.empty?

        invalid('header_text') unless Omni::CampaignParamValidator.valid_header_text?(value)
      end

      def button(buttons, params)
        index = buttons.index { |b| b[:url_has_variable] }
        value = params['button_url_param'].to_s
        return (unexpected('button_url_param') if value.present?) unless index
        return missing('button_url_param') if value.strip.empty?
        return invalid('button_url_param') unless Omni::CampaignParamValidator.valid_body_values?([value])

        invalid('button_index') unless params['button_index'].to_i == index
      end

      def missing(name)
        ['template_param_missing', "Template requires #{name}"]
      end

      def invalid(name)
        ['template_param_invalid', "Invalid #{name}"]
      end

      def unexpected(name)
        ['template_param_unexpected', "Template takes no #{name}"]
      end
    end
  end
end
