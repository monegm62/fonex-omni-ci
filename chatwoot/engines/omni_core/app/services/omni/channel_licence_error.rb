# frozen_string_literal: true

module Omni
  # The licence of the installation has no room for a channel, or has ended. The web app translates the code.
  class ChannelLicenceError < ChannelProvisioner::ProvisionError
    def self.check!
      refused = Omni::InstallationLicence.refusal(:channels)
      raise new(refused) if refused
    end

    def initialize(code)
      super(Omni::InstallationLicence::MESSAGES.fetch(code), code: code)
    end
  end
end
