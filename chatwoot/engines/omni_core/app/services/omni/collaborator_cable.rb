# frozen_string_literal: true

module Omni
  # Who gets the live updates of a conversation. A Collaborator reads only the conversations of
  # their workgroups, so they get
  # no Chatwoot ActionCable payloads (those go to every InboxMember). They get a
  # content-free "refetch" event instead, and the API applies their scope.
  module CollaboratorCable
    EVENT = 'omni.conversation.changed'

    def self.install!
      Omni::Patch.prepend!(::ActionCableListener, ListenerFilter)
      Omni::Patch.prepend!(::NotificationBuilder, NotificationFilter)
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

    # With "Filter by assigned workgroup" on, live updates follow the same limit as the Unified
    # Inbox: only people who may open the conversation get its payloads.
    def self.within_workgroups(conversation, tokens)
      audience = Omni::ConversationAudience.new(conversation)
      audience.limited? ? tokens & audience.tokens : tokens
    end

    # A transfer can take the conversation out of a person's list. The former assignee and the
    # former workgroup's members who can no longer open it get the content-free event, so their
    # list is read again. ``changes``: the conversation's previous_changes.
    def self.tell_left_out!(conversation, changes)
      former_team, former_assignee = %w[team_id assignee_id].map { |key| Array((changes || {})[key]).first }
      return if former_team.blank? && former_assignee.blank?

      former = Omni::WorkgroupMember.joins(:workgroup).where(
        Omni::Workgroup.table_name => { account_id: conversation.account_id, chatwoot_team_id: former_team }
      )
      former = former_team.present? ? former.pluck(:user_id) : []
      tokens = ::User.where(id: [*former, former_assignee])
                     .where(id: ::InboxMember.where(inbox_id: conversation.inbox_id).select(:user_id))
                     .where.not(id: Omni::ConversationAudience.new(conversation).users.select(:id))
                     .pluck(:pubsub_token)
      return if tokens.empty?

      ::ActionCableBroadcastJob.perform_later(
        tokens, EVENT, { account_id: conversation.account_id, conversation_id: conversation.display_id }
      )
    end

    # watching: only those of them who have it open.
    def self.notify!(conversation, watching: nil)
      return if conversation.team_id.blank? || !Omni::CollaboratorPresence.collaborators?(conversation.account_id)

      members = Omni::WorkgroupMember.joins(:workgroup).where(
        Omni::Workgroup.table_name => { account_id: conversation.account_id, chatwoot_team_id: conversation.team_id }
      )
      tokens = Omni::WorkspaceMembership.collaborator_users(conversation.account_id)
                                        .where(id: members.select(:user_id))
                                        .where(id: ::InboxMember.where(inbox_id: conversation.inbox_id).select(:user_id))
                                        .pluck(:pubsub_token)
      tokens &= watching if watching
      return if tokens.empty?

      data = { account_id: conversation.account_id, conversation_id: conversation.display_id }
      ::ActionCableBroadcastJob.perform_later(tokens, EVENT, watching ? data.merge(open_only: true) : data)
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
      def conversation_created(event)
        Omni::LiveInbox::Context.set(change: Omni::LiveInbox.change_of(event.data[:conversation], created: true)) { super }
      end

      def conversation_updated(event)
        Omni::LiveInbox::Context.set(change: Omni::LiveInbox.change_of(event.data[:conversation])) { super }
      end

      private

      # The one exit of every listener broadcast.
      def broadcast(account, tokens, event_name, data, contact: {})
        change = Omni::LiveInbox::Context.change
        data = data.merge(omni_change: change) if change
        super(account, Omni::CollaboratorCable.without_collaborators(account.id, tokens), event_name, data, contact: contact)
      end

      def inbox_user_tokens(conversation)
        watching = Omni::LiveInbox::Context.watching
        return [] if watching&.empty?

        tokens = Omni::CollaboratorCable.within_workgroups(conversation, super)
        watching ? tokens & watching : tokens
      end

      def broadcast_to_inbox_members(event, event_name, **metadata)
        super
        return unless [Events::Types::TEAM_CHANGED, Events::Types::ASSIGNEE_CHANGED].include?(event_name)

        Omni::CollaboratorCable.tell_left_out!(event.data[:conversation], event.data[:changed_attributes])
      end

      # Sent, delivered and read, up to three for each message: only people who have the conversation open see them.
      def broadcast_message_event(message, event_name, **extra)
        watching = Omni::ChatViewers.tokens(message.conversation_id) if event_name == Events::Types::MESSAGE_UPDATED
        Omni::LiveInbox::Context.set(watching: watching) { super }
        Omni::CollaboratorCable.notify!(message.conversation, watching: watching) unless watching&.empty?
      end

      def broadcast_conversation_event(conversation, event_name)
        super
        Omni::CollaboratorCable.notify!(conversation)
      end
    end
  end
end
