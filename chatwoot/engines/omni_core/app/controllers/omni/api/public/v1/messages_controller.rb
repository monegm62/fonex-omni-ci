# frozen_string_literal: true

module Omni
  module Api
    module Public
      module V1
        # Messages to and from the customer. Notes for the team: NotesController.
        class MessagesController < BaseController
          rescue_from(Omni::InboxMessageService::WindowExpiredError) { |e| refuse(:unprocessable_entity, 'window_expired', e.message) }
          rescue_from(Omni::MarketingOptOutGuard::CustomerOptedOutError) do |e|
            refuse(:unprocessable_entity, Omni::MarketingOptOutGuard::ERROR_KEY, e.message)
          end

          def index
            messages = ::Message.where(account_id: account.id, conversation_id: conversation.id).where.not(message_type: :activity)
            messages = messages.where(private: false) unless api_key.can?('notes:read')
            show_page(messages.includes(attachments: { file_attachment: :blob }), :message)
          end

          def create
            write(:created) do
              guard_customer!
              template = body['template']
              next service.create_message!(conversation, params: { content: body['text'] }) unless template

              within_template_limits do
                service.send_template!(conversation, params: template.symbolize_keys.merge(template_name: template['name']))
              end
            end
          end

          private

          def conversation
            @conversation ||= ::Conversation.where(account_id: account.id).find(params[:id])
          end

          # Only a template that went out counts.
          def within_template_limits
            taken = []
            %w[template_minute template_day].each do |kind|
              taken << Omni::PublicApi::RateLimit.count(kind, account.id)
              next unless taken.last.exceeded?

              raise over_limit(taken.last, 'template_limit_reached', 'The limit of templates for this workspace is reached')
            end
            yield
          rescue StandardError
            taken.each(&:give_back!)
            raise
          end

          # A reply to a public comment has its own rules and its own buttons in the inbox.
          def guard_customer!
            raise refusal('contact_blocked', 'This contact is blocked') if conversation.contact.blocked?
            return unless Omni::ChannelConfig.find_by(inbox_id: conversation.inbox_id)&.comment_channel?

            raise refusal('unsupported_channel', 'Messages cannot be sent on this channel')
          end

          def refusal(code, message)
            Omni::PublicApi::Error.new(code, message, status: :unprocessable_entity)
          end

          def service
            Omni::InboxMessageService.new(**service_context)
          end
        end
      end
    end
  end
end
