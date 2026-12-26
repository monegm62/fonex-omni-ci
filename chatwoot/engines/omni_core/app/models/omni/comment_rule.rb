# frozen_string_literal: true

module Omni
  # A rule that answers a comment with a private message (an "auto private reply").
  class CommentRule < ApplicationRecord
    self.table_name = 'omni.comment_rules'

    POST_SCOPES = %w[all specific].freeze
    MAX_KEYWORDS = 50
    MAX_PUBLIC_REPLIES = 10
    MAX_BUTTONS = 3
    MAX_POSTS = 100
    # Meta: a button template holds 640 characters; Instagram text holds 1000 bytes.
    MAX_TEXT = 2000
    MAX_TEXT_WITH_BUTTONS = 640
    MAX_INSTAGRAM_BYTES = 950
    MAX_BUTTON_TITLE = 20

    belongs_to :account, class_name: '::Account'
    has_many :runs, class_name: 'Omni::CommentRuleRun', dependent: nil

    scope :live, -> { where(enabled: true, paused_reason: nil) }

    validates :name, presence: true, length: { maximum: 100 }
    validates :private_message, presence: true
    validates :post_scope, inclusion: { in: POST_SCOPES }
    validate :validate_channels, :validate_posts, :validate_words, :validate_message, :validate_buttons, :validate_public_replies

    before_save :mark_activation

    def covers_post?(post_id)
      post_scope == 'all' || Array(posts).any? { |post| post['post_id'] == post_id }
    end

    def channels
      Omni::ChannelConfig.where(account_id: account_id, id: channel_config_ids)
    end

    def paused_on?(channel_id) = paused_channels.key?(channel_id.to_s)
    def stopped_for?(channel_id) = paused_reason.present? || paused_on?(channel_id)

    # Meta refused one page. The rule goes on for the others; with none left it is paused as a whole.
    # No validations: a rule whose channel was removed since must still stop.
    def pause_on!(channel_id, reason:, code:)
      with_lock do
        pause = { 'reason' => reason, 'code' => code, 'at' => Time.current.iso8601 }
        stopped = paused_channels.merge(channel_id.to_s => pause)
        whole = channel_config_ids.all? { |id| stopped.key?(id.to_s) }
        update_columns(paused_channels: stopped, **(whole ? { paused_reason: reason, paused_code: code, paused_at: Time.current } : {}))
      end
    end

    private

    # Turning a rule on (again) clears a pause and starts counting comments from now.
    def mark_activation
      return unless enabled && (new_record? || enabled_changed?)

      self.activated_at = Time.current
      self.paused_reason = self.paused_code = self.paused_at = nil
      self.paused_channels = {}
    end

    def validate_channels
      found = channels.to_a
      return errors.add(:channel_config_ids, 'choose at least one comment channel') if found.empty?

      wrong = found.size != Array(channel_config_ids).uniq.size || !found.all?(&:comment_channel?)
      errors.add(:channel_config_ids, 'must be comment channels of this workspace') if wrong
    end

    def validate_posts
      return unless post_scope == 'specific'

      list = Array(posts)
      ok = list.size.between?(1, MAX_POSTS) && list.all? { |post| post.is_a?(Hash) && post['post_id'].present? }
      errors.add(:posts, 'choose at least one post') unless ok
    end

    def validate_words
      list = Array(keywords)
      ok = list.size <= MAX_KEYWORDS && list.all? { |word| word.is_a?(String) && word.length.between?(1, 100) }
      errors.add(:keywords, 'are not valid') unless ok
    end

    def validate_message
      text = private_message.to_s
      limit = Array(buttons).any? ? MAX_TEXT_WITH_BUTTONS : MAX_TEXT
      errors.add(:private_message, "is longer than #{limit} characters") if text.length > limit
      return unless channels.any? { |channel| channel.channel_kind == 'instagram_comments' }

      errors.add(:private_message, 'is too long for Instagram') if text.bytesize > MAX_INSTAGRAM_BYTES
    end

    # Meta documents buttons in a private reply for Messenger only, so Instagram gets text.
    def validate_buttons
      list = Array(buttons)
      return if list.empty?

      errors.add(:buttons, 'are not available for Instagram') if channels.any? { |c| c.channel_kind != 'facebook_comments' }
      errors.add(:buttons, "allow at most #{MAX_BUTTONS}") if list.size > MAX_BUTTONS
      errors.add(:buttons, 'need a title and an https link') unless list.all? { |button| valid_button?(button) }
    end

    def valid_button?(button)
      button.is_a?(Hash) && button['title'].to_s.strip.length.between?(1, MAX_BUTTON_TITLE) &&
        button['url'].to_s.start_with?('https://') && button['url'].to_s.length <= 1000
    end

    def validate_public_replies
      list = Array(public_replies)
      ok = list.size <= MAX_PUBLIC_REPLIES && list.all? { |text| text.is_a?(String) && text.length.between?(1, 1000) }
      return errors.add(:public_replies, 'are not valid') unless ok

      # Asked only when they are written: a rule from before this limit goes on as it is.
      least = Omni::CommentRules::PublicReply::MIN_WORDINGS
      return if list.empty? || !public_replies_changed? || Omni::CommentRules::PublicReply.different(list) >= least

      errors.add(:public_replies, "need at least #{least} different texts")
    end
  end
end
