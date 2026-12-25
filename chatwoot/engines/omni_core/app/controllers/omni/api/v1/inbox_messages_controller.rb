# frozen_string_literal: true

module Omni
  module Api
    module V1
      class InboxMessagesController < BaseController
        before_action -> { require_role!('admin') }, only: %i[messaging_limit]
        before_action -> { require_role!('agent') }, only: %i[channel_templates]

        rescue_from Omni::InboxMessageService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::InboxMessageService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        rescue_from Omni::InboxMessageService::WindowExpiredError do |e|
          render json: { error: 'window_expired', message: e.message }, status: :unprocessable_entity
        end

        rescue_from Omni::MarketingOptOutGuard::CustomerOptedOutError do |e|
          render json: { error: Omni::MarketingOptOutGuard::ERROR_KEY, message: e.message }, status: :unprocessable_entity
        end

        def create
          conv = find_accessible_conversation!
          permitted = params.permit(:mode, :content, :subject, :cc_emails, :bcc_emails, attachments: [])
                            .to_h.symbolize_keys
          msg = message_service.create_message!(conv, params: permitted)
          render json: { message: serializer.serialize_message(msg) }, status: :created
        end

        def typing
          message_service.signal_typing!(find_accessible_conversation!, params: params.permit(:typing, :mode))
          head :no_content
        end

        # Who can be mentioned in a Whisper or a Note of this conversation.
        def mentionable_members
          people = Omni::ConversationAudience.new(find_accessible_conversation!).users
                                             .where.not(id: current_omni_user.id).order(:name, :id)
          ser = serializer
          render json: { members: people.map { |person| ser.serialize_user(person) } }
        end

        def retry_attachment
          require_permission!(:inbox_reply)
          return if performed?

          conv = find_accessible_conversation!
          msg = conv.messages.find(params[:message_id])
          result = Omni::MissingAttachmentRetryService.call(msg)
          render json: { message: serializer.serialize_message(msg.reload), result: result.to_s }
        end

        def send_template
          conv = find_accessible_conversation!
          permitted = params.permit(:template_name, :language, body_params: [], header_params: [], button_params: [])
                            .to_h.symbolize_keys
          msg = message_service.send_template!(conv, params: permitted)
          render json: { message: serializer.serialize_message(msg) }, status: :created
        end

        def outbound_email
          permitted = params.permit(:channel_id, :to_email, :contact_name, :subject, :body, :cc_emails, :bcc_emails)
                            .to_h.symbolize_keys
          conv, msg = outbound_service.start_email!(params: permitted)
          ser = serializer
          render json: { conversation: ser.serialize_detail(conv), message: ser.serialize_message(msg) }, status: :created
        end

        def outbound_template
          permitted = params.permit(:channel_id, :phone_number, :contact_name, :template_name, :language,
                                    body_params: [], header_params: [], button_params: []).to_h.symbolize_keys
          conv, msg = outbound_service.start_whatsapp_template!(params: permitted)
          ser = serializer
          render json: { conversation: ser.serialize_detail(conv), message: ser.serialize_message(msg) }, status: :created
        end

        def channel_templates
          cfg = Omni::ChannelConfig.find_by!(account_id: current_workspace.id, id: params[:id])
          render json: { templates: message_service.list_templates(cfg) }
        end

        def messaging_limit
          cfg = Omni::ChannelConfig.find_by!(account_id: current_workspace.id, id: params[:id])
          unless cfg.channel_kind == 'whatsapp_cloud'
            render json: { error: 'unprocessable_entity', message: 'Messaging limit applies to WhatsApp Cloud channels only' },
                   status: :unprocessable_entity
            return
          end

          render json: Omni::WhatsappMessagingLimitService.new(account: current_workspace, channel_config: cfg).call
        end

        private

        def message_service
          Omni::InboxMessageService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
        end

        def outbound_service
          Omni::OutboundConversationService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
        end

        def serializer
          Omni::InboxSerializer.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
        end

        def find_accessible_conversation!
          Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, params: params
          ).accessible_relation.includes(:contact, inbox: :channel).find(params[:id])
        end
      end
    end
  end
end
