# frozen_string_literal: true

module Omni
  module Api
    module V1
      class InboxMessagesController < BaseController
        rescue_from Omni::InboxMessageService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::InboxMessageService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        rescue_from Omni::InboxMessageService::WindowExpiredError do |e|
          render json: { error: 'window_expired', message: e.message }, status: :unprocessable_entity
        end

        def create
          conv = find_accessible_conversation!
          permitted = params.permit(:mode, :content, :subject, :cc_emails, :bcc_emails, attachments: [])
                            .to_h.symbolize_keys
          msg = message_service.create_message!(conv, params: permitted)
          render json: { message: serializer.serialize_message(msg) }, status: :created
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
