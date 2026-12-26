# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Writing Assistant: what omni-ai may know about a conversation a person asked help in.
      # The person must be a member of the token's workspace and see the conversation in the
      # Unified Inbox (Omni::InboxQueryService#accessible_relation); otherwise 404. Only public
      # customer, AI Agent and agent messages (no Notes, no Whispers). Read-only.
      #
      # GET /api/omni/internal/v1/writing/conversations/:conversation_id?user_id=&message_id=
      #   -> { conversation_id, inbox_id, can_write, can_whisper, can_note,
      #        messages: [{ id, role, content }] }  (message_id: that one customer message only)
      class WritingConversationsController < BaseController
        MAX_MESSAGES = 30
        MAX_CONTENT = 2000
        # One message to translate comes longer: omni-ai refuses what is over its own limit.
        MAX_SINGLE_CONTENT = 5000

        def show
          membership = Omni::WorkspaceMembership.active.find_by!(account_id: service_account_id, user_id: params.require(:user_id))
          role = role_of(membership)
          record = Omni::InboxQueryService.new(account: membership.account, user: membership.user, role: role)
                                          .accessible_relation.omni_not_erased.find(params[:conversation_id])
          rights = Omni::InboxSerializer.new(account: membership.account, user: membership.user, role: role)
                                        .composer_rights(record, false)
          render json: rights.slice(:can_write, :can_whisper, :can_note)
                             .merge(conversation_id: record.id, inbox_id: record.inbox_id, messages: messages_of(record))
        end

        private

        # The role the Unified Inbox uses: the membership role capped by the
        # identity provider's last token role (Omni::Rbac.effective_role).
        def role_of(membership)
          Omni::Rbac.effective_role(membership.role, Omni::OidcIdentity.find_by(user_id: membership.user_id)&.omni_role)
        end

        def messages_of(record)
          scope = record.messages.where(private: false, message_type: %i[incoming outgoing]).includes(:attachments)
          if params[:message_id].present?
            return [row(scope.where(message_type: :incoming).find(params[:message_id]), MAX_SINGLE_CONTENT)].compact
          end

          scope.reorder(created_at: :desc, id: :desc).limit(MAX_MESSAGES).to_a.reverse
               .filter_map { |message| row(message, MAX_CONTENT) }
        end

        def row(message, limit)
          content = message.content.to_s.strip
          content = '[attachment]' if content.empty? && message.attachments.any?
          return nil if content.empty?

          role = if message.incoming? then 'customer'
                 elsif message.sender_type == 'AgentBot' then 'assistant'
                 else
                   'agent'
                 end
          { id: message.id, role: role, content: content.truncate(limit) }
        end
      end
    end
  end
end
