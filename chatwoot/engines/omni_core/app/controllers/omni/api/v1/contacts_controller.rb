# frozen_string_literal: true

module Omni
  module Api
    module V1
      class ContactsController < BaseController
        before_action -> { require_role!('supervisor') }, only: %i[show_import]
        before_action -> { require_permission!(:contacts_manage) }, only: %i[create update destroy create_note destroy_note]

        rescue_from Omni::ContactService::ForbiddenError, Omni::ContactImportExportService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::ContactService::ValidationError, Omni::ContactImportExportService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def index
          rel = scoped_contacts(Omni::ContactQueryService.new(account: current_workspace, params: params).filtered_relation)
          page = [params[:page].to_i, 1].max
          per_page = (params[:per_page].presence || 25).to_i.clamp(1, 50)
          items = rel.includes(:label_taggings, :labels).offset((page - 1) * per_page).limit(per_page)
          render json: {
            contacts: items.map { |c| serialize_contact(c) },
            meta: { total: rel.count, page: page, per_page: per_page }
          }
        end

        def show
          contact = find_contact!
          render json: {
            contact: serialize_contact(contact, include_delete_preview: true),
            conversations: contact_conversations(contact),
            tickets: contact_tickets(contact),
            notes: contact.notes.includes(:user).latest.limit(50).map { |n| serialize_note(n) }
          }
        end

        def create
          contact = contact_service.create!(permitted_contact_params)
          render json: { contact: serialize_contact(contact) }, status: :created
        end

        def update
          contact = find_contact!
          updated = contact_service.update!(contact, permitted_contact_params)
          render json: { contact: serialize_contact(updated, include_delete_preview: true) }
        end

        def destroy
          contact = find_contact!
          contact_service.destroy!(contact)
          head :no_content
        end

        def export
          result = import_export_service.export(params: params, format: params[:export_format].presence || 'csv')
          response.set_header('X-Omni-Export-Truncated', result[:truncated].to_s)
          response.set_header('X-Omni-Export-Limit', result[:limit].to_s)
          response.set_header('X-Omni-Export-Total', result[:total].to_s)
          send_data result[:content], filename: result[:filename], type: result[:content_type], disposition: 'attachment'
        end

        def import
          if ActiveModel::Type::Boolean.new.cast(params[:dry_run])
            render json: import_export_service.dry_run_csv(params[:file])
          else
            payload = import_export_service.start_async_import!(params[:file], name: params[:name])
            render json: { import: payload }, status: :accepted
          end
        end

        def show_import
          data_import = current_workspace.data_imports.where(data_type: 'contacts').find(params[:id])
          render json: { import: import_export_service.serialize_import(data_import) }
        end

        def create_note
          contact = find_contact!
          note = contact_service.create_note!(contact, content: params[:content])
          render json: { note: serialize_note(note) }, status: :created
        end

        def destroy_note
          contact = find_contact!
          contact_service.destroy_note!(contact, params[:note_id])
          head :no_content
        end

        private

        def find_contact!
          scoped_contacts(current_workspace.contacts).includes(:label_taggings, :labels).find(params[:id])
        end

        def scoped_contacts(relation)
          return relation unless current_workspace_role == 'collaborator'

          conv_contact_ids = Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          ).accessible_relation.select(:contact_id)
          ticket_contact_ids = Omni::TicketQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          ).visible_relation.where.not(contact_id: nil).select(:contact_id)
          relation.where(id: conv_contact_ids).or(relation.where(id: ticket_contact_ids))
        end

        def contact_service
          @contact_service ||= Omni::ContactService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
        end

        def import_export_service
          @import_export_service ||= Omni::ContactImportExportService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
        end

        def permitted_contact_params
          params.permit(
            :name, :email, :phone_number, :gender, :age, :preferred_language, :country, :country_code,
            :location, :city, tags: [], custom_attributes: {}
          ).to_h.deep_symbolize_keys
        end

        def serialize_contact(contact, include_delete_preview: false)
          extra = contact.additional_attributes || {}
          payload = {
            id: contact.id, name: contact.name.presence || 'Visitor', initials: initials_for(contact.name),
            email: contact.email, phone_number: contact.phone_number, location: contact.location,
            country: extra['country'].presence || contact.country_code.presence,
            country_code: contact.country_code, gender: extra['gender'], age: extra['age'],
            preferred_language: extra['preferred_language'] || extra['preferred_locale'],
            tags: contact.label_list.to_a, custom_attributes: contact.custom_attributes || {},
            last_activity_at: contact.last_activity_at&.iso8601,
            created_at: contact.created_at.iso8601, updated_at: contact.updated_at.iso8601
          }
          payload[:delete_preview] = contact_service.delete_preview(contact) if include_delete_preview
          payload
        end

        def contact_conversations(contact)
          Omni::InboxQueryService.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
                                 .accessible_relation.where(contact_id: contact.id)
                                 .includes(:inbox, :assignee).order(created_at: :desc).limit(30).map do |conv|
            {
              id: conv.id, display_id: conv.display_id, status: conv.status,
              inbox_name: conv.inbox&.name, assignee_name: conv.assignee&.name,
              created_at: conv.created_at.iso8601, last_activity_at: conv.last_activity_at&.iso8601
            }
          end
        end

        def contact_tickets(contact)
          rel = Omni::TicketQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role,
            params: { contact_id: contact.id }
          ).filtered_relation.includes(:workgroup, :assignee, :inbox, :created_by_user, ticket_attachments: { file_attachment: :blob })
          ser = Omni::TicketSerializer.new
          rel.limit(30).map { |t| ser.serialize(t) }
        end

        def serialize_note(note)
          {
            id: note.id, content: note.content, user_id: note.user_id,
            user_name: note.user&.name, created_at: note.created_at.iso8601
          }
        end

        def initials_for(name)
          parts = name.to_s.strip.split(/\s+/)
          return 'C' if parts.empty?

          parts.first(2).map { |p| p[0].upcase }.join
        end
      end
    end
  end
end
