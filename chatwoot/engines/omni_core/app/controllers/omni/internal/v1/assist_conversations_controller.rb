# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Agent Assist (Phase 7 add-on, wayfinder #26): omni-ai reads the
      # conversation a human agent asked a suggested reply for. The user must be
      # a member of the token's workspace and see the conversation in the
      # Unified Inbox (Omni::InboxQueryService#accessible_relation, the rule the
      # inbox itself uses); otherwise 404. Only public customer, AI Agent and
      # agent messages are returned (no Notes, no Whispers), the newest
      # MAX_MESSAGES, oldest first, and only to the assignee. Read-only.
      #
      # GET /api/omni/internal/v1/assist/conversations/:conversation_id?user_id=&system_event=
      #   -> { conversation_id, inbox_id, status, is_assignee, ai_available, flow_may_act, human_replied,
      #        last_customer_message_id, transcript_pending, messages: [{ id, role, content }] }
      class AssistConversationsController < BaseController
        MAX_MESSAGES = 30
        MAX_CONTENT = 2000

        def show
          membership = Omni::WorkspaceMembership.active.find_by!(account_id: service_account_id, user_id: params.require(:user_id))
          role = role_of(membership)
          raise ActiveRecord::RecordNotFound unless Omni::Rbac.can?(role, :inbox_reply)

          record = Omni::InboxQueryService.new(account: membership.account, user: membership.user, role: role)
                                          .accessible_relation.omni_not_erased.find(params[:conversation_id])
          public_messages = record.messages.where(private: false, message_type: %i[incoming outgoing])
          assignee = record.assignee_id == membership.user_id
          render json: payload_for(record, public_messages, assignee)
        end

        private

        def payload_for(record, public_messages, assignee)
          {
            conversation_id: record.id, inbox_id: record.inbox_id, status: record.status, is_assignee: assignee,
            # omni-ai runs a held tool call only while its caller may still act here: ai_available
            # for a channel reply, flow_may_act for a flow's run (started by system_event, if any).
            ai_available: Omni::AiChannelRuntime.available_to_ai?(record),
            flow_may_act: Omni::ConversationOwner.may_act?(record, params[:system_event]),
            transcript_pending: assignee && transcript_pending?(public_messages),
            human_replied: human_replied?(public_messages),
            last_customer_message_id: public_messages.where(message_type: :incoming).maximum(:id),
            # Only the assignee is drafted or searched for, so nobody else sees the contact name or transcript.
            contact_name: assignee ? record.contact&.name.to_s.strip.presence : nil,
            messages: assignee ? recent(public_messages).filter_map { |message| message_row(message) } : []
          }
        end

        # Not a campaign or a rule that went out in somebody's name.
        def human_replied?(public_messages)
          public_messages.where(message_type: :outgoing, sender_type: ['User', nil]).reorder(id: :desc).limit(MAX_MESSAGES)
                         .any? { |message| Omni::MessageAuthor.person?(message) }
        end

        # The role the Unified Inbox uses.
        def role_of(membership)
          Omni::Rbac.effective_role(membership.role, Omni::OidcIdentity.find_by(user_id: membership.user_id)&.omni_role)
        end

        def recent(relation)
          relation.includes(:attachments).reorder(created_at: :desc, id: :desc).limit(MAX_MESSAGES).to_a.reverse
        end

        # A customer voice note nobody answered yet whose transcript is still coming.
        def transcript_pending?(public_messages)
          answered = recent(public_messages.where(message_type: :outgoing))
                     .reverse.find { |message| Omni::MessageAuthor.kind(message) != 'automatic' }&.id.to_i
          public_messages.where(message_type: :incoming).where('messages.id > ?', answered)
                         .where('messages.created_at > ?', Omni::VoiceTranscription::STALE_AFTER.ago).includes(:attachments)
                         .any? { |message| Omni::VoiceTranscription.pending?(message) }
        end

        def message_row(message)
          content = message.content.to_s.strip
          content = '[attachment]' if content.empty? && message.attachments.any?
          return nil if content.empty?

          { id: message.id, role: Omni::MessageAuthor.ai_role(message), content: content.truncate(MAX_CONTENT) }
        end
      end
    end
  end
end
