# frozen_string_literal: true

module Omni
  module Api
    module V1
      class SocialCommentsController < BaseController
        before_action -> { require_role!('supervisor') }, only: %i[toggle_hide destroy]
        before_action -> { require_permission!(:inbox_reply) }, only: %i[reply reply_dm]
        before_action :load_comment

        rescue_from Omni::MetaGraphClient::ApiError do |e|
          render json: { error: 'bad_gateway', message: e.message }, status: :bad_gateway
        end

        def reply
          text = params[:message].to_s.strip
          if text.empty?
            render json: { error: 'unprocessable_entity', message: 'message cannot be blank' }, status: :unprocessable_entity
            return
          end

          result = graph_client.reply_to_comment(
            comment_id: @comment.external_comment_id,
            message: text,
            platform: @comment.platform,
            access_token: channel_access_token!
          )

          msg = create_outgoing_message!(text, 'comment_reply', result['id'])
          render json: { ok: true, external_reply_id: result['id'], message_id: msg.id }
        end

        def reply_dm
          text = params[:message].to_s.strip
          if text.empty?
            render json: { error: 'unprocessable_entity', message: 'message cannot be blank' }, status: :unprocessable_entity
            return
          end

          result = send_private_reply(text)
          unless result
            render json: { error: 'private_reply_not_allowed', message: 'private_reply_not_allowed' },
                   status: :unprocessable_entity
            return
          end

          msg = create_outgoing_message!(text, 'private_dm_reply', result['message_id'])
          render json: { ok: true, dm_replied_at: @comment.dm_replied_at.iso8601, message_id: msg.id }
        end

        def toggle_hide
          next_hidden = params.key?(:hidden) ? ActiveModel::Type::Boolean.new.cast(params[:hidden]) : !@comment.is_hidden
          graph_client.set_comment_hidden(
            comment_id: @comment.external_comment_id,
            hidden: next_hidden,
            platform: @comment.platform,
            access_token: channel_access_token!
          )
          @comment.update!(is_hidden: next_hidden)
          record_audit('social_comment.visibility_changed', { is_hidden: next_hidden })
          render json: { ok: true, id: @comment.id, is_hidden: @comment.is_hidden }
        end

        def destroy
          graph_client.delete_comment(
            comment_id: @comment.external_comment_id,
            access_token: channel_access_token!
          )
          @comment.update!(is_deleted: true)
          record_audit('social_comment.deleted', { external_comment_id: @comment.external_comment_id })
          render json: { ok: true, id: @comment.id, is_deleted: true }
        end

        private

        # Meta allows one private reply per comment, within 7 days of the comment.
        # The row lock stops two requests from both sending it.
        def send_private_reply(text)
          @comment.with_lock do
            next nil unless @comment.private_reply_allowed?

            result = graph_client.reply_in_dm(
              account_external_id: @comment.channel_config.external_account_id,
              comment_id: @comment.external_comment_id,
              message: text,
              access_token: channel_access_token!
            )
            @comment.update!(dm_replied_at: Time.current)
            Omni::CommentRules::ChatContext.sent!(@comment, result)
            result
          end
        end

        def load_comment
          @comment = Omni::SocialComment.where(account_id: current_workspace.id)
                                        .where(conversation_id: visible_conversations.select(:id))
                                        .includes(:channel_config, :conversation)
                                        .find(params[:id])
        end

        def visible_conversations
          Omni::CommentVisibility.conversations(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          )
        end

        def graph_client
          @graph_client ||= Omni::MetaGraphClient.new
        end

        def channel_access_token!
          token = Omni::InstagramCommentToken.current(@comment.channel_config)
          raise Omni::MetaGraphClient::ApiError, 'Channel access token is not configured' if token.blank?

          token
        end

        def create_outgoing_message!(text, reply_kind, external_id)
          ::Message.create!(
            account: current_workspace,
            inbox: @comment.channel_config.inbox,
            conversation: @comment.conversation,
            sender: current_omni_user,
            message_type: :outgoing,
            content: text,
            source_id: external_id.presence,
            content_attributes: { 'social_reply_kind' => reply_kind, 'comment_id' => @comment.id }
          )
        end

        def record_audit(action, metadata)
          Omni::AuditLog.record!(
            action: action,
            actor_user_id: current_omni_user.id,
            account_id: current_workspace.id,
            target_type: 'Omni::SocialComment',
            target_id: @comment.id,
            metadata: metadata,
            request: request
          )
        end
      end
    end
  end
end
