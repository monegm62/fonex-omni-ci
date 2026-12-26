# frozen_string_literal: true

module Omni
  # The mail server one company sends its system e-mail through; without account_id, the installation's.
  class MailSetting < ApplicationRecord
    self.table_name = 'omni.mail_settings'

    SECURITIES = %w[tls starttls none].freeze
    PORTS = [25, 465, 587, 2525, 2526].freeze

    belongs_to :account, class_name: '::Account', optional: true

    def password
      encrypted_password.present? ? Omni::SecretBox.decrypt_string(encrypted_password) : nil
    end

    def password=(value)
      self.encrypted_password = value.present? ? Omni::SecretBox.encrypt_string(value) : nil
    end
  end
end
