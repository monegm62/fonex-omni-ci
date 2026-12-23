# frozen_string_literal: true

module Omni
  # Shapes approved WhatsApp Cloud templates for /channels/:id/templates while
  # preserving all existing Inbox fields (name, language, category, status,
  # components, body_text, variable_count).
  module WhatsappTemplateSerializer
    class << self
      def call(tpl)
        body_text = body_text_for(tpl)
        body_variables = extract_variables(body_text)
        {
          name: tpl['name'], language: tpl['language'], category: tpl['category'],
          status: tpl['status'], components: tpl['components'] || [],
          body_text: body_text, variable_count: body_variables.length,
          parameter_format: parameter_format_for(tpl),
          header: serialize_header(tpl),
          body_variables: body_variables,
          buttons: serialize_buttons(tpl)
        }
      end

      def body_text_for(tpl)
        body_comp = Array(tpl['components']).find { |c| c['type'].to_s.casecmp?('body') }
        body_comp ? body_comp['text'].to_s : tpl['name'].to_s
      end

      private

      def extract_variables(text)
        text.to_s.scan(/\{\{\s*([^}\s]+)\s*\}\}/).flatten.uniq
      end

      def parameter_format_for(tpl)
        tpl['parameter_format'].to_s.strip.casecmp?('named') ? 'named' : 'positional'
      end

      def serialize_header(tpl)
        header = Array(tpl['components']).find { |c| c['type'].to_s.casecmp?('header') }
        return nil unless header

        format = header['format'].to_s.upcase.presence || 'TEXT'
        has_variable = format == 'TEXT' && header['text'].to_s.match?(/\{\{[^}]+\}\}/)
        { format: format, has_variable: has_variable }
      end

      def serialize_buttons(tpl)
        buttons_comp = Array(tpl['components']).find { |c| c['type'].to_s.casecmp?('buttons') }
        Array(buttons_comp&.dig('buttons')).map do |btn|
          btn_type = btn['type'].to_s.upcase
          url_has_variable = btn_type == 'URL' && btn['url'].to_s.match?(/\{\{[^}]+\}\}/)
          { type: btn_type, url_has_variable: url_has_variable, text: btn['text'].to_s }
        end
      end
    end
  end
end
