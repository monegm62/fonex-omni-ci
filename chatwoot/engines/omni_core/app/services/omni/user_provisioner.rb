# frozen_string_literal: true

require 'securerandom'

module Omni
  # Single place that finds or creates the Chatwoot ::User for an email
  # (Phase 11 S1 review): Keycloak JIT provisioning (IdentityMapper) and
  # Admin invite (MembersController) must create the user the same way, so
  # an invited person signing in with the same verified email is linked to
  # the pre-created user instead of getting a second account.
  class UserProvisioner
    def self.find_or_create!(email:, name:)
      normalized_email = email.to_s.strip.downcase
      existing = ::User.where('LOWER(email) = ?', normalized_email).first
      return existing if existing

      password = "Omni!#{SecureRandom.alphanumeric(14)}9aA#"
      user = ::User.new(
        email: normalized_email,
        name: name,
        display_name: name,
        password: password,
        password_confirmation: password,
        confirmed_at: Time.current,
        provider: 'email',
        uid: normalized_email
      )
      user.skip_confirmation! if user.respond_to?(:skip_confirmation!)
      user.save!
      user
    end
  end
end
