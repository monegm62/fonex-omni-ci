# frozen_string_literal: true

module Omni
  # Writes the AI Agent's messages into a conversation as its AgentBot (Phase 7 S6):
  # outgoing replies, carousels, and private notes for the team.
  class AiMessagePoster
    # Channels whose customer-side client renders content_type `cards`. None yet: the web chat draws
    # no cards, so it gets numbered text like every other channel.
    CARD_CHANNEL_TYPES = [].freeze
    MAX_CONTENT = 4000

    def self.cards_supported?(inbox)
      CARD_CHANNEL_TYPES.include?(inbox.channel_type)
    end

    def initialize(conversation:, actor:)
      @conversation = conversation
      @actor = actor
    end

    # read_up_to: the newest message the run was given (Omni::AiReplyRunner).
    def reply!(content, run_id: nil, read_up_to: nil)
      attributes = run_attributes(run_id)
      attributes['omni_ai_read_up_to'] = read_up_to if read_up_to
      create_message!(content: reply_content(content), attributes: attributes)
    end

    # The reply this AI Agent already posted for the same run with the same text, if any.
    def reply_from_run(content, run_id:)
      return nil if run_id.blank?

      # content_attributes is a json column holding a serialized hash (Chatwoot `store`), so it is read
      # the way Chatwoot reads it: unwrap the string, then cast to jsonb.
      @conversation.messages.where(message_type: :outgoing, private: false, sender: @actor.agent_bot, content: reply_content(content))
                   .where("(messages.content_attributes #>> '{}')::jsonb ->> 'ai_run_id' = ?", run_id.to_s).order(:id).first
    end

    # cards: [{ 'title', 'subtitle', 'image_url', 'url' }]. Returns [message, 'cards' | 'text'].
    def carousel!(cards:, text: nil, run_id: nil)
      if self.class.cards_supported?(@conversation.inbox)
        message = create_message!(content: text.to_s.strip.presence, content_type: 'cards',
                                  attributes: run_attributes(run_id).merge(items: cards.map { |card| card_item(card) }))
        return [message, 'cards']
      end

      [create_message!(content: numbered_text(cards, text), attributes: run_attributes(run_id)), 'text']
    end

    def private_note!(content, attributes: { 'omni_kind' => 'note' })
      @conversation.messages.create!(
        account_id: @conversation.account_id, inbox_id: @conversation.inbox_id, sender: @actor.agent_bot,
        message_type: :outgoing, private: true, content: content.to_s.strip.truncate(MAX_CONTENT),
        content_attributes: attributes
      )
    end

    # The note that asks the team to decide a held tool call; the inactivity sweep waits for it.
    def approval_note!(content)
      private_note!(content, attributes: { 'omni_kind' => 'note', 'omni_awaiting_approval' => true })
    end

    private

    def reply_content(content)
      content.to_s.strip.truncate(MAX_CONTENT)
    end

    # The notice goes first, in one send job with the message: two jobs could overtake each other.
    def create_message!(content:, attributes:, content_type: 'text')
      notice = Omni::BotNotice.text_for(@conversation)
      return insert_message!(content: content, attributes: attributes, content_type: content_type) unless notice

      @conversation.transaction do
        first = insert_message!(content: notice, attributes: { 'omni_kind' => 'bot_notice' }, omni_batch: [])
        insert_message!(content: content, attributes: attributes, content_type: content_type, omni_batch: []).tap do |message|
          message.omni_batch = [first.id, message.id]
        end
      end
    end

    def insert_message!(content:, attributes:, content_type: 'text', **rest)
      @conversation.messages.create!(
        account_id: @conversation.account_id, inbox_id: @conversation.inbox_id, sender: @actor.agent_bot,
        message_type: :outgoing, content: content, content_type: content_type, content_attributes: attributes, **rest
      )
    end

    def run_attributes(run_id)
      run_id.present? ? { 'ai_run_id' => run_id.to_s } : {}
    end

    # The card's own title is its button text, so no UI wording is invented here.
    def card_item(card)
      title = card['title'].to_s.strip
      action = if card['url'].present?
                 { type: 'link', text: title, uri: card['url'].to_s }
               else
                 { type: 'postback', text: title, payload: title }
               end
      { title: title, description: card['subtitle'].to_s.strip.presence, media_url: card['image_url'].presence,
        actions: [action] }.compact
    end

    def numbered_text(cards, text)
      lines = cards.each_with_index.map do |card, index|
        line = "#{index + 1}. #{card['title'].to_s.strip}"
        line += " - #{card['subtitle'].to_s.strip}" if card['subtitle'].present?
        line += " (#{card['url']})" if card['url'].present?
        line
      end
      [text.to_s.strip.presence, lines.join("\n")].compact.join("\n\n").truncate(MAX_CONTENT)
    end
  end
end
