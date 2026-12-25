# frozen_string_literal: true

module Omni
  module Api
    module V1
      class TicketsController < BaseController
        rescue_from Omni::TicketService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::TicketService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def index
          rel = query_service.filtered_relation
          page = [params[:page].to_i, 1].max
          per_page = (params[:per_page].presence || 25).to_i.clamp(1, 50)
          items = rel.includes(:contact, :assignee, :workgroup, :inbox, :created_by_user,
                               ticket_attachments: { file_attachment: :blob })
                     .offset((page - 1) * per_page).limit(per_page)
          render json: {
            tickets: items.map { |t| serializer.serialize(t) },
            meta: { total: rel.count, page: page, per_page: per_page }
          }
        end

        def options
          payload = Omni::TicketOptionsBuilder.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          ).build
          render json: payload
        end

        def export
          result = Omni::TicketExportService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          ).export(params: params, format: params[:export_format].presence || 'csv')

          response.set_header('X-Omni-Export-Truncated', result[:truncated].to_s)
          response.set_header('X-Omni-Export-Limit', result[:limit].to_s)
          response.set_header('X-Omni-Export-Total', result[:total].to_s)
          send_data result[:content], filename: result[:filename], type: result[:content_type], disposition: 'attachment'
        end

        def upload
          upload_info = Omni::TicketAttachmentService.new(account: current_workspace, user: current_omni_user)
                                                     .upload_pending_image!(params[:file])
          render json: { upload: upload_info }, status: :created
        end

        def show
          ticket = find_visible_ticket!
          render json: { ticket: serializer.serialize(ticket, detail: true) }
        end

        def create
          ticket = ticket_service.create!(permitted_ticket_params)
          render json: { ticket: serializer.serialize(ticket, detail: true) }, status: :created
        end

        def update
          ticket = find_visible_ticket!
          updated = ticket_service.update!(ticket, permitted_ticket_params)
          render json: { ticket: serializer.serialize(updated, detail: true) }
        end

        def destroy
          ticket = find_visible_ticket!
          ticket_service.destroy!(ticket)
          head :no_content
        end

        def create_attachments
          ticket = find_visible_ticket!
          unless ticket_service.can_edit?(ticket)
            raise Omni::TicketService::ForbiddenError, 'You do not have permission to edit this ticket'
          end

          atts = Omni::TicketAttachmentService.new(account: current_workspace, user: current_omni_user)
                                              .attach_files!(ticket, params[:attachments])
          render json: { attachments: atts.map { |a| serializer.serialize_attachment(a) } }, status: :created
        end

        def destroy_attachment
          ticket = find_visible_ticket!
          unless ticket_service.can_edit?(ticket)
            raise Omni::TicketService::ForbiddenError, 'You do not have permission to edit this ticket'
          end

          Omni::TicketAttachmentService.new(account: current_workspace, user: current_omni_user)
                                       .remove_attachment!(ticket, params[:attachment_id])
          head :no_content
        end

        private

        def query_service
          Omni::TicketQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, params: params
          )
        end

        def ticket_service
          @ticket_service ||= Omni::TicketService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
        end

        def serializer
          @serializer ||= Omni::TicketSerializer.new(ticket_service: ticket_service)
        end

        def find_visible_ticket!
          query_service.visible_relation
                       .includes(:contact, :assignee, :workgroup, :inbox, :created_by_user,
                                 conversation: :inbox, ticket_attachments: { file_attachment: :blob })
                       .find(params[:id])
        end

        def permitted_ticket_params
          params.permit(
            :conversation_id, :contact_id, :inbox_id, :subject, :description_html, :description,
            :ticket_type, :status, :priority, :category, :assignee_id, :workgroup_id, :due_at,
            tags: [], attachments: [], pending_blob_signed_ids: [], custom_attributes: {}
          ).to_h.deep_symbolize_keys
        end
      end
    end
  end
end
