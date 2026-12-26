# frozen_string_literal: true

require 'ipaddr'

module Omni
  # A key of the public API. It belongs to one workspace. The full key is shown once: only its hash is kept.
  class ApiKey < ApplicationRecord
    self.table_name = 'omni.api_keys'

    class LimitReachedError < StandardError; end

    PERMISSIONS = %w[
      contacts:read contacts:write conversations:read messages:read messages:write notes:read notes:write
      tickets:read tickets:write labels:read labels:write
    ].freeze
    MAX_ACTIVE = 20
    MAX_RANGES = 20
    FORMAT = /\Aomni_[A-Za-z0-9]{10}_[A-Za-z0-9]{43}\z/
    PREFIX_LENGTH = 15
    # What a key without a row is compared with: a wrong key takes the same steps as a revoked one.
    NO_DIGEST = ('0' * 64).freeze
    STAMP_EVERY = 1.minute

    belongs_to :account, class_name: '::Account'
    has_many :requests, class_name: 'Omni::ApiRequest', dependent: :delete_all, inverse_of: :api_key

    before_validation do
      self.name = name.to_s.strip
      self.permissions = Array(permissions).map(&:to_s).uniq
    end

    validates :name, presence: true, length: { maximum: 80 }
    validates :permissions, presence: true
    validate :permissions_known, :ranges_readable
    validate(on: :create) { errors.add(:expires_at, 'must be in the future') if expires_at&.past? }

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :active, -> { where(revoked_at: nil).where('expires_at IS NULL OR expires_at > ?', Time.current) }
    # The keys that this member made and that go on working without them.
    scope :left_by, ->(membership) { for_account(membership.account_id).active.where(created_by_user_id: membership.user_id).order(:id) }

    # => [key, the full key, never to be read again]
    def self.issue!(account:, user:, **attributes)
      raw = "omni_#{SecureRandom.alphanumeric(10)}_#{SecureRandom.alphanumeric(43)}"
      key = new(account: account, created_by_user_id: user.id, key_prefix: raw[0, PREFIX_LENGTH], key_digest: digest(raw), **attributes)
      # The lock keeps two Admins from both adding the last key.
      Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id).with_lock do
        full = for_account(account.id).active.count >= MAX_ACTIVE
        raise LimitReachedError, "A workspace has at most #{MAX_ACTIVE} active API keys" if full

        key.save!
      end
      [key, raw]
    end

    # The live key `raw` is, read from the database every time: revoking works at once.
    def self.authenticate(raw)
      raw = raw.to_s.b
      raw = '' unless FORMAT.match?(raw)
      key = find_by(key_prefix: raw[0, PREFIX_LENGTH])
      right = ActiveSupport::SecurityUtils.secure_compare(digest(raw), key&.key_digest || NO_DIGEST)
      key if right && key&.live?
    end

    def self.digest(raw)
      Digest::SHA256.hexdigest(raw)
    end

    def live?
      revoked_at.nil? && (expires_at.nil? || expires_at.future?)
    end

    def allows_address?(address)
      return true if allowed_ranges.empty?

      caller_ip = IPAddr.new(address.to_s).native
      allowed_ranges.any? { |range| IPAddr.new(range).then { |r| r.family == caller_ip.family && r.include?(caller_ip) } }
    rescue IPAddr::Error
      false
    end

    # At most one write a minute, however busy the key is.
    def stamp_use!(address)
      return if last_used_at && last_used_at > STAMP_EVERY.ago

      self.class.where(id: id).update_all(last_used_at: Time.current, last_used_ip: address.to_s.first(45))
    end

    def can?(permission)
      permissions.include?(permission)
    end

    # The bot that signs this key's messages, under the key's name: reports never take them for an agent's work.
    # The row is locked only to make the bot: with a lock for every message, the messages of a key would wait
    # for each other.
    def bot!
      bot || with_lock do
        bot || ::AgentBot.create!(account: account, name: name, description: 'Public API').tap { |made| update!(agent_bot_id: made.id) }
      end
    end

    private

    def bot
      agent_bot_id && ::AgentBot.find_by(id: agent_bot_id, account_id: account_id)
    end

    def permissions_known
      errors.add(:permissions, 'are not known') if (permissions - PERMISSIONS).any?
    end

    def ranges_readable
      return errors.add(:allowed_ranges, "are more than #{MAX_RANGES}") if allowed_ranges.size > MAX_RANGES

      self.allowed_ranges = allowed_ranges.map(&:strip).compact_blank.map do |range|
        parsed = IPAddr.new(range)
        # A range that takes everybody in is a mistake: no range at all says the same.
        raise IPAddr::InvalidPrefixError if parsed.prefix.zero?

        "#{parsed}/#{parsed.prefix}"
      end.uniq
    rescue IPAddr::Error
      errors.add(:allowed_ranges, 'must be IP addresses or ranges')
    end
  end
end
