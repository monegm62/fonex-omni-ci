# frozen_string_literal: true

module Omni
  module Csat
    # What the survey changes in Chatwoot, only for its own messages. Installed by the engine.
    module Hooks
      def self.install!
        {
          '::Message' => MessageHook, '::Conversation' => ConversationHook,
          '::MessageContentPresenter' => PresenterHook, '::CsatSurveyService' => ChatwootSurveyHook,
          '::Whatsapp::Providers::WhatsappCloudService' => WhatsappSendHook,
          '::Facebook::SendOnFacebookService' => MessengerSendHook, '::Instagram::BaseSendService' => InstagramSendHook,
          '::Whatsapp::IncomingMessageBaseService' => WhatsappAnswerHook,
          '::Messages::Facebook::MessageBuilder' => MessengerAnswerHook,
          '::Messages::Instagram::BaseMessageBuilder' => InstagramAnswerHook
        }.each do |name, hook|
          Omni::Patch.prepend!(name.constantize, hook)
        end
      end

      module MessageHook
        # Chatwoot's own answer endpoints (any rating, its own window) refuse our surveys.
        def csat_survey_expired?
          Omni::Csat.survey?(self) || super
        end

        def email_notifiable_message?
          (!private? && Omni::Csat.survey?(self)) || super
        end
      end

      # The link in Chatwoot's recap e-mail to a web chat visitor leads to our page.
      module ConversationHook
        def csat_survey_link
          survey = messages.input_csat.reorder(:id).last
          survey && Omni::Csat.survey?(survey) ? Omni::Csat.page_url(survey) : super
        end
      end

      module PresenterHook
        def outgoing_content
          return super unless Omni::Csat.survey?(__getobj__) && conversation.inbox.email?

          ::Messages::MarkdownRendererService.new(
            Omni::Csat.email_body(__getobj__), conversation.inbox.channel_type, conversation.inbox.channel
          ).render
        end

        private

        def should_append_survey_link?
          !Omni::Csat.survey?(__getobj__) && super
        end
      end

      # With the workspace switch on, this survey replaces the per-inbox one: never both.
      module ChatwootSurveyHook
        def perform
          super unless Omni::Csat.enabled?(conversation.account_id) || Omni::StopConversation.closed?(conversation)
        end
      end

      module WhatsappSendHook
        def send_message(phone_number, message)
          return super unless Omni::Csat.buttons?(message)

          @message = message
          message.content_attributes = message.content_attributes.merge('items' => Omni::Csat.buttons(message))
          send_interactive_text_message(phone_number, message)
        end
      end

      module MessengerSendHook
        private

        def fb_text_message_payload
          return super unless Omni::Csat.buttons?(message)

          { text: message.content, quick_replies: Omni::Csat.quick_replies(message) }
        end
      end

      module InstagramSendHook
        private

        def message_params
          params = super
          params[:message][:quick_replies] = Omni::Csat.quick_replies(message) if Omni::Csat.buttons?(message)
          params
        end
      end

      module WhatsappAnswerHook
        private

        def process_locked_message
          message = messages_data.first
          return if !outgoing_echo && Omni::Csat.consume(
            inbox, message.dig(:interactive, :button_reply, :id), sender_id: message[:from], reply_to: message.dig(:context, :id),
                                                                  source_id: message[:id]
          )

          super
        end
      end

      module MessengerAnswerHook
        def perform
          payload = response.instance_variable_get(:@messaging)&.dig('message', 'quick_reply', 'payload')
          return if !@outgoing_echo && Omni::Csat.consume(@inbox, payload, sender_id: @sender_id, source_id: response.identifier)

          super
        end
      end

      module InstagramAnswerHook
        def perform
          payload = @messaging.dig(:message, :quick_reply, :payload)
          return if !@outgoing_echo && Omni::Csat.consume(@inbox, payload, sender_id: sender_id, source_id: message_identifier)

          super
        end
      end
    end
  end
end
