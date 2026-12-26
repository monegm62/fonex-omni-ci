# frozen_string_literal: true

require 'openssl'

# Without ACTIVE_RECORD_ENCRYPTION_* of its own, an installation encrypts Chatwoot's secret columns with keys
# derived from OMNI_SECRETS_KEY, which it already has for our copy (security review, finding 12).
module RecordEncryptionEnv
  NAMES = %w[PRIMARY_KEY DETERMINISTIC_KEY KEY_DERIVATION_SALT].freeze

  def self.apply(env = ENV)
    return unless env['ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY'].to_s.empty?

    secret = secret_of(env)
    return if secret.empty?

    NAMES.each do |name|
      env["ACTIVE_RECORD_ENCRYPTION_#{name}"] = OpenSSL::HMAC.hexdigest('SHA256', secret, "omni:active_record:#{name.downcase}")
    end
  end

  # The same source and order as Omni::SecretBox.
  def self.secret_of(env)
    file = env['OMNI_SECRETS_KEY_FILE'].to_s.strip
    return File.read(file).strip if !file.empty? && File.readable?(file)

    env['OMNI_SECRETS_KEY'].to_s.strip
  end
end
