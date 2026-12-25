# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The signed-in person's own mentions in the current workspace. The text of the note is
      # not in the answer: it is read in the conversation, where the access rules apply.
      class MentionsController < BaseController
        LIMIT = 50

        def index
          rows = mine.includes(:primary_actor, secondary_actor: :sender).order(created_at: :desc, id: :desc).limit(LIMIT)
          render json: { mentions: rows.map { |row| serialize(row) }, unread_count: unread_count }
        end

        # One mention (``id``), or all of them.
        def read
          rows = mine.where(read_at: nil)
          rows = rows.where(id: params[:id]) if params[:id].present?
          rows.update_all(read_at: Time.current, updated_at: Time.current)
          render json: { unread_count: unread_count }
        end

        private

        def mine
          open_to_me = Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          ).accessible_relation
          current_omni_user.notifications.where(
            account_id: current_workspace.id, notification_type: 'conversation_mention',
            primary_actor_type: 'Conversation', primary_actor_id: open_to_me.select(:id)
          )
        end

        def unread_count
          mine.where(read_at: nil).count
        end

        def serialize(row)
          {
            id: row.id, conversation_id: row.primary_actor_id, display_id: row.primary_actor.display_id,
            sender_name: Omni::MentionNotice.sender_name(row),
            read_at: row.read_at&.iso8601, created_at: row.created_at.iso8601
          }
        end
      end
    end
  end
end
