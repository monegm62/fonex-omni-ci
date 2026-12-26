# frozen_string_literal: true

module Omni
  # One Item of the contract turned into what a channel can show: an interactive message where
  # the channel has one and the item fits Meta's limits, else numbered text (the customer answers
  # "2" and omni-flows matches the number). The numbers run over the buttons in order, across all
  # cards; a link button shows its address and takes no number.
  class FlowItem
    # Messenger and Instagram take less in one message; their send services cut the text into parts.
    TEXT_LIMITS = { 'web_chat' => 4000, 'facebook' => 4000, 'instagram' => 4000, 'whatsapp' => 4096 }.freeze
    KINDS = %w[text typing quick_replies cards list buttons].freeze
    MAX_BUTTONS = 30
    MAX_CARDS = 10
    MAX_PAYLOAD = 200

    def initialize(raw)
      @raw = raw
      invalid! unless raw.is_a?(Hash) && KINDS.include?(raw['kind'])
      invalid! unless content_present? && buttons.size <= MAX_BUTTONS && cards.size <= MAX_CARDS
      invalid! unless buttons.all? { |b| b['title'].is_a?(String) && b['title'].strip.present? && b['payload'].to_s.length <= MAX_PAYLOAD }
    end

    # Message attributes (content, content_type, content_attributes) for the channel; nil when
    # the channel shows nothing (typing: no channel here sends it to the customer).
    def message_for(channel)
      return nil if @raw['kind'] == 'typing'

      message = interactive(channel) || { content: numbered_text.truncate(TEXT_LIMITS.fetch(channel)), content_type: 'text' }
      pressable = buttons.reject { |b| b['url'].present? }.map { |b| b.slice('title', 'payload') }
      message[:content_attributes] = (message[:content_attributes] || {}).merge('omni_flow_buttons' => pressable) if pressable.any?
      message
    end

    private

    def invalid!
      raise Omni::FlowError.new('invalid_items', 'An item is not one the contract allows')
    end

    def content_present?
      case @raw['kind']
      when 'typing' then true
      when 'text' then @raw['text'].to_s.strip.present?
      when 'cards' then cards.any?
      else buttons.any?
      end
    end

    def list(value)
      return [] if value.nil?

      invalid! unless value.is_a?(Array) && value.all?(Hash)
      value
    end

    def cards
      list(@raw['cards'])
    end

    def buttons
      return cards.flat_map { |card| list(card['buttons']) } if @raw['kind'] == 'cards'

      list(@raw['kind'] == 'list' ? @raw['rows'] : @raw['buttons'])
    end

    def interactive(channel)
      return nil if buttons.any? { |b| b['url'].present? } # only text can show a link's address
      return nil unless (channel == 'whatsapp' && whatsapp_fits?) || (channel == 'facebook' && messenger_fits?)

      items = buttons.map do |b|
        { 'title' => b['title'].strip, 'value' => b['payload'].to_s, 'description' => b['description'].presence }.compact
      end
      { content: body, content_type: 'input_select', content_attributes: { 'items' => items } }
    end

    # Reply buttons (up to 3, no description) or a list (up to 10 rows), as Chatwoot sends them.
    def whatsapp_fits?
      return false if %w[text cards].include?(@raw['kind'])

      as_list = buttons.size > 3 || buttons.any? { |b| b['description'].present? }
      buttons.size <= 10 && unique?('title') && unique?('payload') && whatsapp_rows_fit?(as_list) &&
        body.present? && body.length <= (as_list ? 4096 : 1024)
    end

    def whatsapp_rows_fit?(as_list)
      buttons.all? do |b|
        b['payload'].present? && b['title'].strip.length <= (as_list ? 24 : 20) && b['description'].to_s.length <= 72
      end
    end

    # Quick replies: up to 13, short titles, no description.
    def messenger_fits?
      %w[quick_replies buttons list].include?(@raw['kind']) && buttons.size <= 13 && unique?('title') &&
        buttons.all? { |b| b['title'].strip.length <= 20 && b['description'].blank? } &&
        body.present? && body.length <= ::Facebook::SendOnFacebookService::MAX_TEXT
    end

    def unique?(key)
      buttons.map { |b| b[key].to_s.strip.downcase }.uniq.size == buttons.size
    end

    # The text above the choices: text, or header / body / footer.
    def body
      header = @raw['header']
      header = header.values_at('text', 'link').compact_blank.join("\n") if header.is_a?(Hash)
      [@raw['text'], header, @raw['body'], @raw['footer']].map { |part| part.to_s.strip }.compact_blank.join("\n\n")
    end

    def numbered_text
      return [body, numbered_lines(buttons).join("\n")].compact_blank.join("\n\n") unless @raw['kind'] == 'cards'

      number = 0
      cards.map do |card|
        choices = list(card['buttons'])
        lines = numbered_lines(choices, from: number)
        number += choices.count { |b| b['url'].blank? }
        [card['title'], card['subtitle'], web_url(card['media_url']), *lines].compact_blank.join("\n")
      end.join("\n\n")
    end

    def numbered_lines(choices, from: 0)
      number = from
      choices.map do |button|
        title = button['title'].strip
        next "#{title}: #{web_url(button['url'])}" if button['url'].present?

        "#{number += 1}. #{[title, button['description'].presence].compact.join(' - ')}"
      end
    end

    def web_url(value)
      return nil if value.blank?

      uri = URI.parse(value.to_s.strip)
      invalid! unless %w[http https].include?(uri.scheme&.downcase) && uri.host.present?
      uri.to_s
    rescue URI::InvalidURIError
      invalid!
    end
  end
end
