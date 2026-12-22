# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # POST /api/omni/internal/v1/ai_messages — omni-ai posts an AI reply into a
      # conversation as an outgoing bot message (Phase 7 S6), e.g. after a
      # reviewer approved a held tool call. Refused once a person holds the
      # conversation, so the AI never talks over an agent.
      class AiMessagesController < AiBaseController
        def create
          conversation
          actor = ai_actor
          return unless actor

          content = params[:content].to_s.strip
          return render_error('invalid_content', 'content is required', :unprocessable_entity) if content.empty?
          return render_error('conversation_closed', 'The conversation is not open', :conflict) unless conversation.open?
          unless Omni::AiChannelRuntime.available_to_ai?(conversation)
            return render_error('human_holds', 'A person is handling this conversation', :conflict)
          end

          poster = Omni::AiMessagePoster.new(conversation: conversation, actor: actor)
          # omni-ai retrying the same post: answer with the stored message.
          existing = poster.reply_from_run(content, run_id: params[:run_id])
          return render_message(existing, :ok, duplicate: true) if existing

          message = ActiveRecord::Base.transaction do
            posted = poster.reply!(content, run_id: params[:run_id])
            audit!('ai_message.created', actor, 'message_id' => posted.id)
            posted
          end
          render_message(message, :created)
        end

        private

        def render_message(message, status, duplicate: false)
          body = { ok: true, message: { id: message.id, conversation_id: conversation.id, content: message.content,
                                        created_at: message.created_at.iso8601 } }
          body[:duplicate] = true if duplicate
          render json: body, status: status
        end

        def render_error(code, message, status)
          render json: { ok: false, error: code, message: message }, status: status
        end
      end
    end
  end
end
