# frozen_string_literal: true

module Omni
  module Api
    module V1
      # "Mute post": a supervisor who is not limited to workgroups, from a comment conversation that they may open; an
      # Admin also from the settings of the comment channel, by the link of the post.
      class MutedPostsController < BaseController
        PER_PAGE = 20

        before_action -> { require_role!(params[:conversation_id] ? 'supervisor' : 'admin') }
        before_action :require_every_workgroup!

        def index
          page = [params[:page].to_i, 1].max
          rows = channel_posts.order(muted_at: :desc, id: :desc).offset((page - 1) * PER_PAGE).limit(PER_PAGE + 1).to_a
          render json: { posts: rows.first(PER_PAGE).map { |post| serialize(post) }, more: rows.size > PER_PAGE }
        end

        def create
          return refuse('muted_until_must_be_later') if params[:muted_until].present? && !later(params[:muted_until])

          channel, post_id, permalink = target
          return refuse('post_not_found') if post_id.blank?

          post = Omni::PostMute.new(channel).on!(post_id, until_at: later(params[:muted_until]),
                                                          by: current_omni_user, permalink: permalink)
          audit('social_post.muted', post)
          render json: { post: serialize(post) }, status: :created
        end

        def destroy
          post = params[:conversation_id] ? Omni::SocialPost.of_conversation(conversation) : channel_posts.find(params[:id])
          return refuse('post_not_found') unless post&.persisted?

          Omni::PostMute.off!(post)
          audit('social_post.unmuted', post)
          render json: { post: serialize(post) }
        end

        private

        def require_every_workgroup!
          return if Omni::PostMute.allowed?(account: current_workspace, user: current_omni_user, role: current_workspace_role)

          render json: { error: 'forbidden', message: 'not_for_limited_supervisors' }, status: :forbidden
        end

        def target
          if params[:conversation_id]
            post = Omni::SocialPost.of_conversation(conversation)
            [post&.channel_config, post&.post_id, post&.permalink]
          else
            found = Omni::CommentRules::PostFinder.new(channel).by_link(params[:link])
            [channel, found&.dig('post_id'), Omni::AdReferralRecorder.link(found&.dig('permalink') || params[:link])]
          end
        end

        def conversation
          @conversation ||= Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, params: params
          ).accessible_relation.find(params[:conversation_id])
        end

        def channel
          @channel ||= Omni::ChannelConfig.where(account_id: current_workspace.id, channel_kind: %w[facebook_comments instagram_comments])
                                          .find(params[:channel_id])
        end

        def channel_posts
          Omni::SocialPost.muted.where(account_id: current_workspace.id, channel_config_id: channel.id)
        end

        # nil for a time that is not one, or is over.
        def later(text)
          time = Time.zone.parse(text.to_s)
          time if time&.future?
        rescue ArgumentError
          nil
        end

        def refuse(message)
          render json: { error: 'unprocessable_entity', message: message }, status: :unprocessable_entity
        end

        def serialize(post)
          post.as_card.merge(id: post.id, can_mute: true, muted_at: post.muted_at&.iso8601, skipped_comments: post.skipped_comments)
        end

        def audit(action, post)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::SocialPost', target_id: post.id,
            metadata: { post_id: post.post_id, channel_config_id: post.channel_config_id, muted_until: post.muted_until&.iso8601 }.compact,
            request: request
          )
        end
      end
    end
  end
end
