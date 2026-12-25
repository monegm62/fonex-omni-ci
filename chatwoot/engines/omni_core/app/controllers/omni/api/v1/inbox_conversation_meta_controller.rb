# frozen_string_literal: true

module Omni
  module Api
    module V1
      class InboxConversationMetaController < BaseController
        RUN_ID = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/

        rescue_from Omni::InboxActionService::ForbiddenError, Omni::InboxExportService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::InboxActionService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def export
          conv = find_accessible_conversation!
          include_internal = ActiveModel::Type::Boolean.new.cast(params[:include_internal])
          fmt = params[:export_format].presence || params[:format_type].presence || 'txt'
          result = Omni::InboxExportService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          ).export(conv, format: fmt, include_internal: include_internal)

          send_data result[:content], filename: result[:filename], type: result[:content_type], disposition: 'attachment'
        end

        def troubleshoot
          conv = find_accessible_conversation!
          cfg = Omni::ChannelConfig.find_by(account_id: current_workspace.id, inbox_id: conv.inbox_id)
          failed = conv.messages.where(status: :failed).reorder(created_at: :desc).limit(20)
          entry = Omni::QueueEntry.for_account(current_workspace.id).where(conversation_id: conv.id).order(created_at: :desc).first
          render json: {
            conversation_id: conv.id, display_id: conv.display_id, can_reply: conv.can_reply?,
            channel: {
              id: cfg&.id, kind: cfg&.channel_kind, name: conv.inbox.name,
              status: cfg.nil? || cfg.enabled? ? 'active' : 'disabled'
            },
            queue_entry: entry&.slice(:id, :status, :priority, :handover_count, :enqueued_at,
                                      :assigned_at, :handover_deadline_at),
            failed_messages: failed.map do |m|
              {
                id: m.id, content: m.content.to_s.truncate(120),
                error: m.content_attributes&.dig('external_error'), created_at: m.created_at.iso8601
              }
            end
          }
        end

        def flows_audit
          conv = find_accessible_conversation!
          events = Omni::ConversationEvent.for_conversation(current_workspace.id, conv.id).includes(:actor_user).limit(200)
          entries = Omni::QueueEntry.for_account(current_workspace.id).where(conversation_id: conv.id).order(created_at: :asc)
          ser = serializer
          render json: {
            events: events.map { |ev| ser.serialize_event(ev) },
            queue_history: entries.map { |e| e.slice(:id, :status, :priority, :handover_count, :enqueued_at, :assigned_at, :completed_at) },
            runs: flow_runs(conv)
          }
        end

        # One run of this conversation with its steps, for Inspect Details in the Inbox.
        def flow_run
          conv = find_accessible_conversation!
          return run_not_found unless RUN_ID.match?(params[:run_id])

          page = params[:steps_page].to_s[/\A[1-9][0-9]{0,3}\z/]
          render json: Omni::FlowsClient.new.run(account_id: current_workspace.id, conversation_id: conv.id,
                                                 run_id: params[:run_id], steps_page: page)
        rescue Omni::FlowsClient::NotFound
          run_not_found
        rescue Omni::FlowsClient::Error => e
          Rails.logger.error("[Omni] flow run unavailable for conversation #{conv.id}: #{e.message}")
          render json: { error: 'flows_unavailable', message: 'Automation Studio did not answer' }, status: :bad_gateway
        end

        def sessions
          conv = find_accessible_conversation!
          setting = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id) ||
                    Omni::WorkspaceSetting.new(account_id: current_workspace.id)
          rel = if setting.resolved_livechat_settings[:show_aggregated_sessions]
                  query_service.accessible_relation.where(contact_id: conv.contact_id)
                else
                  query_service.accessible_relation.where(id: conv.id)
                end
          ser = serializer
          render json: { sessions: rel.order(created_at: :desc).limit(50).map { |c| ser.serialize_session(c) } }
        end

        def attachments
          conv = find_accessible_conversation!
          can_see_private = conv.assignee_id == current_omni_user.id || Omni::Rbac.at_least?(current_workspace_role, 'supervisor')
          msg_rel = conv.messages
          msg_rel = msg_rel.where(private: false) unless can_see_private
          atts = ::Attachment.where(message_id: msg_rel.select(:id)).includes(file_attachment: :blob).order(created_at: :desc)
          atts = atts.where(file_type: params[:file_type]) if params[:file_type].present?
          ser = serializer
          render json: { attachments: atts.limit(100).map { |a| ser.serialize_attachment(a) } }
        end

        def update_contact
          conv = find_accessible_conversation!
          attrs = params.permit(:name, :email, :phone_number, :gender, :age, :preferred_language, :country,
                                :location, tags: [], custom_attributes: {}).to_h.symbolize_keys
          contact = Omni::InboxActionService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          ).update_contact!(conv, attrs: attrs)
          render json: { contact: serializer.serialize_contact_full(contact) }
        end

        private

        # nil, not an empty list, when omni-flows does not answer: the screen says which it is.
        def flow_runs(conversation)
          Omni::FlowsClient.new.runs(account_id: current_workspace.id, conversation_id: conversation.id)
        rescue Omni::FlowsClient::Error => e
          Rails.logger.error("[Omni] flow runs unavailable for conversation #{conversation.id}: #{e.message}")
          nil
        end

        def run_not_found
          render json: { error: 'not_found', message: 'Run not found' }, status: :not_found
        end

        def query_service
          Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, params: params
          )
        end

        def serializer
          Omni::InboxSerializer.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
        end

        def find_accessible_conversation!
          query_service.accessible_relation.includes(:contact, :assignee, :team, inbox: :channel).find(params[:id])
        end
      end
    end
  end
end
