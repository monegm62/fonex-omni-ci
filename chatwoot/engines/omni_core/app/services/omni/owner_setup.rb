# frozen_string_literal: true

module Omni
  # What `rake omni:set_owner` does. Returns the temporary password of a new Keycloak account, else nil.
  class OwnerSetup
    class Refused < StandardError; end

    def initialize(email:, name:, replace: false, keycloak: Omni::KeycloakAdminClient.new)
      @email = email
      @name = name
      @replace = replace
      @keycloak = keycloak
    end

    def call
      refuse_second_owner!
      missing = Omni::KeycloakAdminClient.missing_settings
      raise Refused, "Set #{missing.join(', ')} first." if missing.any?

      password = create_account_if_new
      ActiveRecord::Base.transaction do
        installation = Omni::Installation.current.lock!
        refuse_second_owner!
        user = Omni::UserProvisioner.find_or_create!(email: @email, name: @name)
        installation.update!(owner_user_id: user.id)
        Omni::AuditLog.record!(action: 'installation.owner_set', target_type: 'Omni::Installation', target_id: installation.id,
                               metadata: { user_id: user.id })
      end
      password
    end

    private

    def refuse_second_owner!
      current = Omni::Installation.first&.owner
      return if current.nil? || @replace || current.email.casecmp?(@email)

      raise Refused, 'An owner exists already. Use REPLACE=1 to replace.'
    end

    def create_account_if_new
      return if @keycloak.find_by_email(@email)

      password = "Omni-#{SecureRandom.alphanumeric(16)}9a"
      @keycloak.create_account!(email: @email, name: @name, password: password, email_verified: true, temporary: true)
      password
    rescue Omni::KeycloakAdminClient::Error => e
      raise Refused, "Keycloak: #{e.message}"
    end
  end
end
