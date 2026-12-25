# frozen_string_literal: true

module Omni
  # Refuses an internal mail server when it is typed; every connection checks again, as DNS can change.
  module MailHostCheck
    MESSAGE = 'The address is not a public address'

    def self.call!(attrs)
      attrs.values_at(:imap_address, :smtp_address).compact_blank.each { |host| SafeMailServer.resolve(host.to_s) }
    rescue SafeMailServer::DisallowedAddressError
      raise Omni::ChannelProvisioner::ProvisionError, MESSAGE
    end
  end
end
