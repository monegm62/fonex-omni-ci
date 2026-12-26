# frozen_string_literal: true

module Omni
  # Each company has its own Meta app (owner's decision): Meta limits, reviews and blocks an app as a whole, and
  # its secret signs the events of everybody on it. So the secret of an app that another company uses is refused.
  # Secrets are read and compared in memory, never put in a query, a log line or an answer.
  module MetaAppSecret
    TAKEN = 'meta_app_taken'
    MESSAGE = 'This Meta app is already connected in another workspace.'
    SHARED_KEY = 'omni:shared_meta_app'

    module_function

    # Inside the transaction that saves the channel: the lock lets one company at a time claim an app.
    def claim!(account_id, secret)
      secret = secret.to_s.strip
      return if secret.empty?

      lock!(secret)
      users = holders.filter_map { |id, held| id if ActiveSupport::SecurityUtils.secure_compare(held, secret) }.uniq
      # Shared before this rule: it goes on working, and the installation owner sees it (shared_account_ids).
      return if users.empty? || users.include?(account_id)

      raise Omni::ChannelProvisioner::ProvisionError.new(MESSAGE, code: TAKEN)
    end

    # The companies that share an app with another one. Read again every few minutes: it opens every secret.
    def shared_account_ids
      Rails.cache.fetch(SHARED_KEY, expires_in: 5.minutes) do
        holders.group_by(&:last).values.map { |rows| rows.map(&:first).uniq }.select { |ids| ids.size > 1 }.flatten.uniq
      end
    end

    # [company, secret] of every channel. A closed company uses nothing.
    def holders
      open = ::Account.where.not(status: :closed).select(:id)
      numbers = ::Channel::Whatsapp.where(account_id: open).pluck(:account_id, :provider_config)
                                   .map { |id, config| [id, config.to_h['app_secret']] }
      others = Omni::ChannelConfig.where(account_id: open, channel_kind: Omni::ChannelMetaConcern::KINDS)
                                  .select(:id, :account_id, :encrypted_credentials).map { |config| [config.account_id, secret_of(config)] }
      (numbers + others).filter_map { |id, secret| [id, secret.to_s.strip] if secret.present? }
    end

    # A row of another key must not stop everybody from connecting.
    def secret_of(config)
      config.credentials['app_secret']
    rescue Omni::SecretBox::DecryptionError
      Rails.logger.warn("[Omni::MetaAppSecret] the access of channel_config #{config.id} cannot be read")
      nil
    end

    def lock!(secret)
      digest = OpenSSL::HMAC.hexdigest('SHA256', Omni::SecretBox.signing_key, "omni:meta_app_secret:#{secret}")
      sql = ActiveRecord::Base.sanitize_sql_array(['SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', "omni:meta_app:#{digest}"])
      ActiveRecord::Base.connection.execute(sql)
    end
  end
end
