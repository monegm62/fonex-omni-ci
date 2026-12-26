# frozen_string_literal: true

module Omni
  module Api
    module V1
      class InboxConversationsController < BaseController
        rescue_from Omni::InboxActionService::ForbiddenError, Omni::TicketService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::InboxActionService::ValidationError, Omni::TicketService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def index
          return unless authorize_mode!

          result = query_service.execute
          items = Omni::InboxRows.new(account: current_workspace, serializer: serializer)
                                 .call(result[:conversations], read_us: result[:meta][:listed_us])
          render json: { conversations: items, meta: result[:meta] }
        rescue ArgumentError => e
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def show
          return unless authorize_mode!

          conv = find_accessible_conversation!
          read_only = params[:mode].to_s == 'investigate'
          ser = serializer
          msgs = load_messages(conv)
          events = Omni::ConversationEvent.for_conversation(current_workspace.id, conv.id).includes(:actor_user)
                                          .where.not(event_type: 'automation_dispatch').limit(200)
          Omni::SocialPostContent.refresh!(conv) if conv.additional_attributes&.key?('social_platform')
          render json: {
            conversation: ser.serialize_detail(conv, read_only: read_only),
            messages: msgs.map { |m| ser.serialize_message(m) },
            events: events.map { |ev| ser.serialize_event(ev) }
          }
        end

        def join
          conv, event = action_service.join!(find_accessible_conversation!)
          ser = serializer
          render json: { conversation: ser.serialize_detail(conv), event: ser.serialize_event(event) }
        end

        def transfer
          conv, event = action_service.transfer!(
            find_accessible_conversation!,
            target_type: params[:target_type], target_id: params[:target_id], note: params[:note]
          )
          ser = serializer
          render json: { conversation: ser.serialize_detail(conv), event: ser.serialize_event(event) }
        end

        # Who can receive this conversation.
        def transfer_agents
          require_permission!(:inbox_reply)
          return if performed?

          service = Omni::InboxTransferService.new(account: current_workspace, user: current_omni_user)
          render json: { agents: serializer.serialize_receivers(service.receivers(find_accessible_conversation!).to_a) }
        end

        def snooze
          conv, event = action_service.snooze!(find_accessible_conversation!, snoozed_until: params[:snoozed_until])
          ser = serializer
          render json: { conversation: ser.serialize_detail(conv), event: ser.serialize_event(event) }
        end

        def unsnooze
          conv, = action_service.unsnooze!(find_accessible_conversation!)
          render json: { conversation: serializer.serialize_detail(conv) }
        end

        def resolve
          ticket_attrs = permitted_ticket_params
          conv, ticket = action_service.resolve!(find_accessible_conversation!, ticket_params: ticket_attrs)
          payload = { conversation: serializer.serialize_detail(conv) }
          payload[:ticket] = serialize_ticket(ticket) if ticket
          render json: payload
        end

        def reopen
          conv = action_service.reopen!(find_accessible_conversation!)
          render json: { conversation: serializer.serialize_detail(conv) }
        end

        def update_labels
          conv = action_service.update_labels!(find_accessible_conversation!, slugs: params[:labels])
          render json: { conversation: serializer.serialize_detail(conv) }
        end

        def update_sentiment
          unless Omni::Rbac.can?(current_workspace_role, :inbox_reply)
            return render json: { error: 'forbidden', message: 'Collaborators cannot edit sentiment' }, status: :forbidden
          end

          conv = find_accessible_conversation!
          record = Omni::CustomerSentiment.apply_human_override!(conv, user: current_omni_user, sentiment: params[:sentiment])
          evidence = Omni::CustomerSentiment.evidence_map(conv, record)
          render json: { sentiment: Omni::CustomerSentiment.serialize(record, evidence_by_id: evidence) }
        rescue ArgumentError => e
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def mark_read
          seen_at = action_service.mark_read!(find_accessible_conversation!)
          render json: { agent_last_seen_at: seen_at.iso8601 }
        end

        private

        def authorize_mode!
          return true unless params[:mode].to_s == 'investigate'
          return true if Omni::Rbac.at_least?(current_workspace_role, 'supervisor')

          render json: { error: 'forbidden', message: "Investigate mode requires at least 'supervisor' role" },
                 status: :forbidden
          false
        end

        def query_service
          Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, params: params
          )
        end

        def action_service
          Omni::InboxActionService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
        end

        def serializer
          Omni::InboxSerializer.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
        end

        def find_accessible_conversation!
          query_service.accessible_relation.includes(:contact, :assignee, :team, inbox: :channel).find(params[:id])
        end

        def load_messages(conv)
          rel = conv.messages.includes(:sender, attachments: { file_attachment: :blob }).reorder(created_at: :asc, id: :asc)
          rel = rel.where(id: ...params[:before_id].to_i) if params[:before_id].present?
          rel.last(100)
        end

        def permitted_ticket_params
          return nil if params[:ticket].blank?

          params[:ticket].permit(
            :subject, :description_html, :ticket_type, :priority, :category, tags: [], attachments: []
          ).to_h.symbolize_keys
        end

        def serialize_ticket(ticket)
          {
            id: ticket.id, ticket_number: ticket.ticket_number, display_number: ticket.display_number,
            subject: ticket.subject, status: ticket.status, priority: ticket.priority,
            created_at: ticket.created_at.iso8601
          }
        end
      end
    end
  end
end
