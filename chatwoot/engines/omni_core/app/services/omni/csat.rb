# frozen_string_literal: true

module Omni
  # Customer satisfaction survey: what it says, who gets it and how an answer is recognised.
  module Csat
    RATINGS = { 'satisfied' => 5, 'not_satisfied' => 1 }.freeze
    ANSWER_WINDOW = 24.hours
    BUTTON = /\Aomni_csat:(\d+):(satisfied|not_satisfied|agent)\z/
    TOKEN_PURPOSE = :omni_csat
    # `agent` is the title of a button: WhatsApp, Messenger and Instagram cut it at 20 characters.
    TEXTS = {
      'en' => {
        question: 'Rate your conversation', satisfied: '😍 Satisfied', not_satisfied: '😡 Not satisfied',
        thanks: 'Thank you for submitting the rating', comment_label: "Do you have any thoughts you'd like to share?",
        comment_placeholder: 'Your feedback (optional)', submit: 'Submit feedback', agent: 'Talk to a person',
        expired: 'This link has expired.'
      },
      'ar' => {
        question: 'قيم محادثتك', satisfied: '😍 راضي', not_satisfied: '😡 غير راضي',
        thanks: 'شكرا لك على تقييم المحادثة', comment_label: 'هل لديك أي أفكار ترغب في مشاركتها؟',
        comment_placeholder: 'ملاحظاتك على الخدمة المقدمة (اختياري)', submit: 'إرسال التقييم', agent: 'تحدث مع خدمة العملاء',
        expired: 'انتهت صلاحية هذا الرابط.'
      }
    }.freeze

    module_function

    def enabled?(account_id)
      Omni::WorkspaceSetting.where(account_id: account_id, csat_survey_enabled: true).exists?
    end

    # A survey this module sent; Chatwoot's own surveys are left as they are.
    def survey?(message)
      message.input_csat? && message.content_attributes['omni_csat'].present?
    end

    def texts(locale)
      TEXTS[locale.to_s.first(2)] || TEXTS['en']
    end

    def locale_of(message)
      message.additional_attributes&.dig('omni_csat_locale') || 'en'
    end

    # nil: a channel without support, nothing is sent there (comments included).
    def channel_of(conversation)
      return 'email' if conversation.inbox.channel_type == 'Channel::Email'

      config = Omni::InboundDispatcher.channel_config(conversation.inbox_id)
      config && Omni::InboundDispatcher.channel_of(conversation, config)
    end

    # A survey, or the thanks that offer an agent: its buttons name the survey.
    def buttons?(message)
      survey?(message) || message.additional_attributes&.dig('omni_csat_offer').present?
    end

    # The choices as buttons whose id names the survey.
    def buttons(message)
      survey_id = message.additional_attributes&.dig('omni_csat_offer') || message.id
      message.content_attributes['items'].map do |item|
        { 'title' => item['title'], 'value' => "omni_csat:#{survey_id}:#{item['value']}" }
      end
    end

    def quick_replies(message)
      buttons(message).map { |b| { content_type: 'text', title: b['title'], payload: b['value'] } }
    end

    def token(message)
      Rails.application.message_verifier(TOKEN_PURPOSE)
           .generate(message.id, purpose: TOKEN_PURPOSE, expires_at: message.created_at + ANSWER_WINDOW)
    end

    def message_for_token(token)
      id = Rails.application.message_verifier(TOKEN_PURPOSE).verified(token.to_s, purpose: TOKEN_PURPOSE)
      message = id && ::Message.find_by(id: id)
      message if message && survey?(message)
    end

    def page_url(message)
      "#{ENV.fetch('FRONTEND_URL', '').chomp('/')}/api/omni/v1/csat-survey?token=#{CGI.escape(token(message))}"
    end

    # Markdown of the e-mail: the links only open a page, the click there records the answer.
    def email_body(message)
      page = page_url(message)
      links = message.content_attributes['items'].map { |item| "[#{item['title']}](#{page}&choice=#{item['value']})" }
      [message.content, *links].join("\n\n")
    end

    # A pressed button of a messaging channel. True when it was an answer: it is then not stored as
    # a message, so it cannot reopen, start a bot or count as waiting. Only the customer the survey
    # went to can press it: their address, or (WhatsApp) the id of the message they answered.
    # source_id: the channel's id of the press, kept when it becomes a request for an agent.
    def consume(inbox, payload, sender_id:, reply_to: nil, source_id: nil)
      match = BUTTON.match(payload.to_s)
      message = match && inbox.messages.find_by(id: match[1])
      return false unless message && survey?(message)

      mine = message.conversation.contact_inbox&.source_id == sender_id.to_s
      return false unless mine || (reply_to.present? && answered?(message, reply_to))
      return ask_for_agent(message, source_id) if match[2] == AgentRequest::CHOICE

      Omni::Csat::AnswerRecorder.new(message).record!(match[2], thank: true)
      true
    end

    # The message the customer answered is the survey, or the thanks with the button that came after it. Only its
    # receiver knows it, so it stands for them where the press has another id than the one stored (WhatsApp user IDs).
    def answered?(survey, source_id)
      survey.source_id == source_id ||
        survey.conversation.messages.where(source_id: source_id)
              .exists?(["additional_attributes->>'omni_csat_offer' = ?", survey.id.to_s])
    end

    # Where another conversation of the customer is open, the press belongs there: an ordinary message.
    def ask_for_agent(survey, source_id)
      link = survey.conversation.contact_inbox
      return false if link.nil? || link.conversations.where.not(status: :resolved).exists?

      AgentRequest.call(survey, source_id: source_id)
    end

    # Tells whoever has the conversation open to read it again (no content over the cable). The list shows no rating.
    def refresh(conversation)
      tokens = Omni::ConversationAudience.new(conversation).tokens
      return if tokens.empty?

      ::ActionCableBroadcastJob.perform_later(
        tokens, Omni::CollaboratorCable::EVENT,
        { account_id: conversation.account_id, conversation_id: conversation.display_id, open_only: true }
      )
    end

    # The rating shown to the agent on the conversation.
    def latest(conversation)
      response = ::CsatSurveyResponse.where(account_id: conversation.account_id, conversation_id: conversation.id)
                                     .order(:created_at, :id).last
      return unless response

      { rating: response.rating >= 4 ? 'satisfied' : 'not_satisfied', comment: response.feedback_message }
    end
  end
end
