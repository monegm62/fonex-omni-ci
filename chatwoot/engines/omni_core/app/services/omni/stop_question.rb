# frozen_string_literal: true

module Omni
  # A typed stop ends the offers at once. One question then asks whether it means every message, because
  # the same word can also mean "cancel my order". The answer is a button of ours, tapped or typed.
  module StopQuestion
    KIND = 'stop_question'
    PAYLOAD = /\Aomni-stop:(offers|all)\z/
    ASK_AGAIN_AFTER = 1.day.to_i
    # WhatsApp takes 20 letters on a button.
    TEXTS = {
      'en' => { question: 'You will get no more offers from us. Do you want to stop order updates and other messages too?',
                'offers' => 'Stop offers only', 'all' => 'Stop all messages' },
      'ar' => { question: 'لن تصلك عروض منا بعد الآن. هل تريد أيضًا إيقاف تحديثات الطلبات والرسائل الأخرى؟',
                'offers' => 'إيقاف العروض فقط', 'all' => 'إيقاف كل الرسائل' }
    }.freeze
    # Said in full, these need no question before them.
    PLAIN = { 'offers' => TEXTS.values.pluck('offers'), 'all' => [*TEXTS.values.pluck('all'), 'وقف كل الرسايل', 'وقف كل الرسائل'] }.freeze
    # The first buttons, still in customers' chats. Alone they say nothing about stopping.
    ANSWERS = { 'offers' => ['Offers only', 'العروض فقط'], 'all' => ['All messages', 'كل الرسائل'] }.freeze

    module_function

    def ask!(message)
      conversation = message.conversation
      return unless ::Redis::Alfred.set(asked_key(conversation), '1', nx: true, ex: ASK_AGAIN_AFTER)

      texts = TEXTS[Omni::FlowMessagePayload.new(conversation, message).language.to_s.split(/[-_]/).first.to_s.downcase] || TEXTS['en']
      conversation.messages.create!(
        account_id: conversation.account_id, inbox_id: conversation.inbox_id, message_type: :outgoing,
        content: texts[:question], content_type: 'input_select',
        content_attributes: { 'omni_kind' => KIND, 'omni_automated' => true,
                              'items' => %w[offers all].map { |value| { 'title' => texts[value], 'value' => "omni-stop:#{value}" } } }
      )
    end

    # 'offers', 'all', or nil when the message says neither.
    def answer(message)
      payload = message.content_attributes.to_h.with_indifferent_access.dig(:whatsapp_button_reply, :payload)
      return payload.to_s[PAYLOAD, 1] if payload

      typed = Omni::ArabicNormalizer.keyword(message.content.to_s.squish)
      choice_in(PLAIN, typed) || (choice_in(ANSWERS, typed) if asked?(message.conversation))
    end

    def choice_in(words, typed)
      words.find { |_choice, titles| titles.any? { |title| Omni::ArabicNormalizer.keyword(title) == typed } }&.first
    end

    def asked?(conversation) = ::Redis::Alfred.exists?(asked_key(conversation))

    # The customer's number, not the conversation: it can be closed before the answer comes.
    def asked_key(conversation) = "omni:stop:asked:#{conversation.contact_inbox_id}"
  end
end
