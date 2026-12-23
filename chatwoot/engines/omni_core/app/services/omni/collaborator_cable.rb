# frozen_string_literal: true

module Omni
  # A Collaborator reads only the conversations of their workgroups, so they get
  # no Chatwoot ActionCable payloads (those go to every InboxMember). They get a
  # content-free "refetch" event instead, and the API applies their scope.
  module CollaboratorCable
    EVENT = 'omni.conversation.changed'

    def self.install!
      ::ActionCableListener.prepend(ListenerFilter) unless ::ActionCableListener.include?(ListenerFilter)
      ::NotificationBuilder.prepend(NotificationFilter) unless ::NotificationBuilder.include?(NotificationFilter)
    end

    # A Collaborator is notified only about their workgroups (InboxQueryService#collaborator_scope).
    def self.may_notify?(account_id, user_id, actor)
      conversation = actor.is_a?(::Conversation) ? actor : actor.try(:conversation)
      return true if conversation.blank? || !Omni::WorkspaceMembership.collaborator?(account_id, user_id)

      Omni::Workgroup.for_account(account_id).joins(:workgroup_members)
                     .where(Omni::WorkgroupMember.table_name => { user_id: user_id })
                     .where.not(chatwoot_team_id: nil).exists?(chatwoot_team_id: conversation.team_id)
    end

    # The pubsub token is per user, so the role is checked for this account only.
    def self.without_collaborators(account_id, tokens)
      return tokens if tokens.blank? || !Omni::CollaboratorPresence.collaborators?(account_id)

      tokens - Omni::WorkspaceMembership.collaborator_users(account_id).pluck(:pubsub_token)
    end

    def self.notify!(conversation)
      return if conversation.team_id.blank? || !Omni::CollaboratorPresence.collaborators?(conversation.account_id)

      members = Omni::WorkgroupMember.joins(:workgroup).where(
        Omni::Workgroup.table_name => { account_id: conversation.account_id, chatwoot_team_id: conversation.team_id }
      )
      tokens = Omni::WorkspaceMembership.collaborator_users(conversation.account_id)
                                        .where(id: members.select(:user_id))
                                        .where(id: ::InboxMember.where(inbox_id: conversation.inbox_id).select(:user_id))
                                        .pluck(:pubsub_token)
      return if tokens.empty?

      ::ActionCableBroadcastJob.perform_later(
        tokens, EVENT, { account_id: conversation.account_id, conversation_id: conversation.display_id }
      )
    end

    # Prepended on ::NotificationBuilder by install!: mentions, participants and the rest.
    module NotificationFilter
      private

      def user_can_access_conversation?
        super && Omni::CollaboratorCable.may_notify?(account.id, user.id, primary_actor)
      end
    end

    # Prepended on ::ActionCableListener by install!.
    module ListenerFilter
      private

      # The one exit of every listener broadcast.
      def broadcast(account, tokens, event_name, data, contact: {})
        super(account, Omni::CollaboratorCable.without_collaborators(account.id, tokens), event_name, data, contact: contact)
      end

      def broadcast_message_event(message, event_name, **extra)
        super
        Omni::CollaboratorCable.notify!(message.conversation)
      end

      def broadcast_conversation_event(conversation, event_name)
        super
        Omni::CollaboratorCable.notify!(conversation)
      end
    end
  end
end
