# frozen_string_literal: true

module Omni
  module CommentRules
    # Sends one queued run: checks again that it may still be sent, keeps the page's rate,
    # claims the comment so nothing else sends to it, then calls Meta at most once.
    class Sender
      MAX_ATTEMPTS = 5

      def initialize(run, graph: Omni::MetaGraphClient.new)
        @run = run
        @graph = graph
      end

      def call
        return unless @run.status == 'queued'

        reason = skip_reason
        return @run.finish!('skipped', reason) if reason

        wait = claim
        return reschedule(wait) if wait

        deliver if @run.status == 'sending'
      end

      private

      def rule = @run.comment_rule
      def comment = @run.social_comment
      def channel = @run.channel_config

      def skip_reason
        setting = Omni::WorkspaceSetting.find_by(account_id: @run.account_id)
        return 'switched_off' unless setting&.comment_rules_enabled && Omni::CompanyStatus.active?(@run.account_id)
        return 'rule_off' unless rule&.enabled
        return 'rule_paused' if rule.stopped_for?(channel.id)
        return 'channel_off' unless channel.enabled?
        return 'page_refused' if channel.meta_blocked?
        return 'hidden_or_deleted' if comment.reload.is_hidden || comment.is_deleted

        'too_old' unless comment.commented_at > Omni::SocialComment::PRIVATE_REPLY_WINDOW.ago
      end

      # nil when claimed (or settled); else the seconds to wait for the page's rate.
      def claim
        Omni::CommentRuleRun.transaction do
          lock_page!
          next nil unless @run.reload.status == 'queued'

          wait = Omni::CommentRules::PageRate.wait_for(@run)
          next wait if wait

          claim_comment
          nil
        end
      end

      def claim_comment
        comment.with_lock do
          next @run.finish!('skipped', 'already_replied') if comment.dm_replied_at

          comment.update!(dm_replied_at: Time.current)
          @run.update!(status: 'sending', attempted_at: Time.current, attempts: @run.attempts + 1)
        end
      end

      # One claim at a time per page, so two workers cannot both take the last slot.
      def lock_page!
        sql = ActiveRecord::Base.sanitize_sql_array(
          ['SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', "omni:comment_rules:#{channel.id}"]
        )
        ActiveRecord::Base.connection.execute(sql)
      end

      def deliver
        text = message_text
        result = @graph.reply_in_dm(account_external_id: channel.external_account_id,
                                    comment_id: comment.external_comment_id, message: text,
                                    buttons: rule.buttons, access_token: access_token)
        Omni::CommentRules::ChatContext.sent!(comment, result)
        @run.finish!('sent')
        record(text, 'private_dm_reply', result['message_id'])
        public_reply
      rescue Omni::MetaGraphClient::ApiError => e
        refused(e)
      end

      def message_text
        name = comment.commenter_name.to_s
        name = '' if ['Facebook User', 'Instagram User'].include?(name)
        rule.private_message.gsub('{name}') { name }.strip
      end

      def access_token
        token = Omni::InstagramCommentToken.current(channel)
        raise Omni::MetaGraphClient::ApiError.new('Channel access token is not configured', code: 190) if token.blank?

        token
      end

      def public_reply
        return if Array(rule.public_replies).empty?

        text = Omni::CommentRules::PublicReply.take(@run)
        return @run.update!(reason: 'public_reply_limit') unless text

        result = @graph.reply_to_comment(comment_id: comment.external_comment_id, message: text,
                                         platform: comment.platform, access_token: access_token)
        record(text, 'comment_reply', result['id'])
      rescue Omni::MetaGraphClient::ApiError => e
        # The private message went out; only the public line is missing.
        @run.update!(reason: 'public_reply_failed', meta_code: e.code_label)
        pause(e) if Omni::CommentRules::MetaFailure.classify(e) == :pause
      end

      def record(text, kind, external_id)
        ::Message.create!(
          account_id: @run.account_id, inbox: channel.inbox, conversation: comment.conversation,
          message_type: :outgoing, content: text, source_id: external_id.presence,
          content_attributes: { 'social_reply_kind' => kind, 'comment_id' => comment.id,
                                'omni_comment_rule_id' => @run.comment_rule_id }
        )
      end

      def refused(error)
        case Omni::CommentRules::MetaFailure.classify(error)
        when :retry then retry_later(error)
        when :unknown then @run.finish!('failed', 'unknown_outcome', code: error.code_label)
        when :pause
          release_claim
          @run.finish!('failed', 'page_refused', code: error.code_label)
          pause(error)
        else
          release_claim
          @run.finish!('failed', 'meta_refused', code: error.code_label)
        end
      end

      def retry_later(error)
        release_claim
        return @run.finish!('failed', 'rate_limited', code: error.code_label) if @run.attempts >= MAX_ATTEMPTS

        @run.finish!('queued', 'rate_limited', code: error.code_label)
        reschedule((2**@run.attempts).minutes.to_i)
      end

      # Meta refused it, so a person may still answer this comment.
      def release_claim
        comment.update!(dm_replied_at: nil)
      end

      # Meta refuses the page, not this rule: every rule stops for this page, and for no other.
      def pause(error)
        Omni::CommentRule.live.where(account_id: @run.account_id).where('channel_config_ids @> ?', [channel.id].to_json)
                         .find_each { |one| one.pause_on!(channel.id, reason: error.message.to_s.truncate(200), code: error.code_label) }
        Omni::AuditLog.record!(action: 'comment_rule.paused', account_id: @run.account_id,
                               target_type: 'Omni::CommentRule', target_id: rule.id,
                               metadata: { name: rule.name, channel: channel.inbox.name, code: error.code_label,
                                           channel_config_id: channel.id })
      end

      def reschedule(wait)
        Omni::CommentRuleSendJob.set(wait: wait.seconds).perform_later(@run.id)
      end
    end
  end
end
