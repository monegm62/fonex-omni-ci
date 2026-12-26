# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Auto private replies: rules an Admin writes to answer comments with a private message.
      class CommentRulesController < BaseController
        RUNS_LIMIT = 50

        before_action -> { require_role!('admin') }

        def index
          render json: { enabled: setting&.comment_rules_enabled == true,
                         rules: rules.order(:id).map { |rule| serialize(rule) },
                         channels: comment_channels.map { |c| serialize_channel(c) } }
        end

        def create
          rule = Omni::CommentRule.new(account_id: current_workspace.id, **rule_params)
          rule.save!
          audit('comment_rule.created', rule)
          render json: { rule: serialize(rule) }, status: :created
        end

        def update
          rule = rules.find(params[:id])
          rule.update!(rule_params)
          audit('comment_rule.updated', rule)
          render json: { rule: serialize(rule) }
        end

        def destroy
          rule = rules.find(params[:id])
          rule.destroy!
          audit('comment_rule.deleted', rule)
          render json: { deleted: true, id: rule.id }
        end

        def runs
          rows = Omni::CommentRuleRun.where(account_id: current_workspace.id)
                                     .includes(:comment_rule, :social_comment).order(id: :desc).limit(RUNS_LIMIT)
          render json: { runs: rows.map { |run| serialize_run(run) } }
        end

        def posts
          render json: { posts: Omni::CommentRules::PostFinder.new(channel).recent }
        end

        def resolve_post
          post = Omni::CommentRules::PostFinder.new(channel).by_link(params[:link])
          return render json: { post: post } if post

          render json: { error: 'unprocessable_entity', message: 'post_not_found' }, status: :unprocessable_entity
        end

        private

        def serialize_channel(config)
          { id: config.id, name: config.brand_label.presence || config.inbox.name, kind: config.channel_kind }
        end

        def rules = Omni::CommentRule.where(account_id: current_workspace.id)
        def setting = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)

        def comment_channels
          Omni::ChannelConfig.where(account_id: current_workspace.id, channel_kind: %w[facebook_comments instagram_comments])
                             .includes(:inbox).order(:id)
        end

        def channel
          comment_channels.find(params[:channel_id])
        end

        def rule_params
          permitted = params.permit(:name, :enabled, :post_scope, :private_message, channel_config_ids: [], keywords: [],
                                                                                    public_replies: [], posts: %i[post_id permalink text],
                                                                                    buttons: %i[title url])
          out = permitted.to_h.symbolize_keys
          out[:keywords] = clean(out[:keywords]) if out.key?(:keywords)
          out[:public_replies] = clean(out[:public_replies]) if out.key?(:public_replies)
          out[:channel_config_ids] = Array(out[:channel_config_ids]).map(&:to_i).uniq if out.key?(:channel_config_ids)
          out
        end

        def clean(list)
          Array(list).map { |item| item.to_s.strip }.reject(&:empty?).uniq
        end

        def serialize(rule)
          rule.slice(:id, :name, :enabled, :channel_config_ids, :post_scope, :posts, :keywords, :private_message,
                     :buttons, :public_replies, :paused_reason, :paused_code)
              .merge(paused_at: rule.paused_at&.iso8601, paused_channels: paused_channels(rule))
        end

        # Only pages the rule still has.
        def paused_channels(rule)
          rule.paused_channels.slice(*rule.channel_config_ids.map(&:to_s))
              .map { |id, pause| { channel_id: id.to_i, reason: pause['reason'], code: pause['code'] } }
        end

        def serialize_run(run)
          comment = run.social_comment
          { id: run.id, rule_id: run.comment_rule_id, rule_name: run.comment_rule&.name, status: run.status,
            reason: run.reason, meta_code: run.meta_code, commenter_name: comment.commenter_name,
            comment: comment.body.to_s.truncate(140), permalink_url: comment.permalink_url,
            conversation_id: comment.conversation_id, created_at: run.created_at.iso8601, sent_at: run.sent_at&.iso8601 }
        end

        # Rule texts are the business's own words, not a customer's.
        def audit(action, rule)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::CommentRule', target_id: rule.id,
            metadata: { name: rule.name, enabled: rule.enabled, channel_config_ids: rule.channel_config_ids }, request: request
          )
        end
      end
    end
  end
end
