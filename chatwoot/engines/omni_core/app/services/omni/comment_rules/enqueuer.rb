# frozen_string_literal: true

module Omni
  module CommentRules
    # Picks the one rule that answers a new comment and queues the send. Only one of rule,
    # AI Agent and flow ever answers a comment: AI Agents and flows do not run on comment
    # channels, and a private reply by a person (dm_replied_at) stops the rule.
    class Enqueuer
      def self.call(comment)
        new(comment).call
      end

      def initialize(comment)
        @comment = comment
        @channel = comment.channel_config
      end

      def call
        return unless switched_on? && !own_page?

        rule = matching_rule
        create_run(rule) if rule
      end

      private

      def switched_on?
        Omni::WorkspaceSetting.find_by(account_id: @comment.account_id)&.comment_rules_enabled == true
      end

      # Our own comments and the page's replies are never answered.
      def own_page?
        @comment.commenter_id.present? && @comment.commenter_id == @channel.external_account_id.to_s
      end

      def matching_rule
        Omni::CommentRule.live.where(account_id: @comment.account_id).order(:id).to_a.find do |rule|
          rule.channel_config_ids.include?(@channel.id) && !rule.paused_on?(@channel.id) && rule.activated_at <= @comment.created_at &&
            rule.covers_post?(@comment.post_id) && Omni::CommentRules::KeywordMatch.any?(rule.keywords, @comment.body)
        end
      end

      def create_run(rule)
        return if Omni::CommentRuleRun.exists?(social_comment_id: @comment.id)

        reason = skip_reason
        run = insert(rule, reason ? 'skipped' : 'queued', reason)
        # Once per person per post: the unique index decides between two comments at once.
        run ||= insert(rule, 'skipped', 'already_replied_to_person')
        Omni::CommentRuleSendJob.perform_later(run.id) if run&.status == 'queued'
        run
      end

      def skip_reason
        return 'hidden_or_deleted' if @comment.is_hidden || @comment.is_deleted
        return 'already_replied' if @comment.dm_replied_at

        'too_old' unless @comment.private_reply_allowed?
      end

      # nil when a unique index refused the row.
      def insert(rule, status, reason)
        Omni::CommentRuleRun.transaction(requires_new: true) do
          Omni::CommentRuleRun.create!(
            account_id: @comment.account_id, comment_rule: rule, channel_config: @channel, social_comment: @comment,
            post_id: @comment.post_id, commenter_id: @comment.commenter_id.to_s, status: status, reason: reason
          )
        end
      rescue ActiveRecord::RecordNotUnique
        nil
      end
    end
  end
end
