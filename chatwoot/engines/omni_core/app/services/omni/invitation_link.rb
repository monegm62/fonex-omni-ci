# frozen_string_literal: true

module Omni
  # What the holder of an invitation link may do before signing in: learn whether to choose a
  # password or to log in, and choose that password once.
  #
  # In :email mode the token proves the mailbox. In :link mode the Admin saw it too, so the new
  # account's e-mail is marked not verified and it can never take over a person known here.
  class InvitationLink
    PASSWORD_LENGTH = (8..128)

    def initialize(token, request: nil, keycloak: Omni::KeycloakAdminClient.new)
      @invitation = Omni::Invitation.find_by_token(token) || raise(InvitationError, :invitation_expired)
      @request = request
      @keycloak = keycloak
    end

    # True when the person already has an account and only has to log in.
    def account?
      asking_keycloak do
        existing_account?.tap { |found| refuse_taken_email! unless found }
      end
    end

    # Creates the account with the password the person typed. An account that exists is never touched.
    def open!(password)
      raise InvitationError, :password_rejected unless password.is_a?(String) && PASSWORD_LENGTH.cover?(password.length)

      asking_keycloak do
        raise InvitationError, :account_exists if existing_account?

        refuse_taken_email!
        keycloak_id = @keycloak.create_account!(email: @invitation.email, name: @invitation.full_name, password: password,
                                                email_verified: by_email?)
        remember!(keycloak_id)
        # No workspace on this row: its Admin would learn who had no account before.
        Omni::AuditLog.record!(action: 'invitation.account_created', target_type: 'Omni::Invitation', target_id: @invitation.id,
                               request: @request)
      end
      @invitation.email
    end

    private

    def asking_keycloak
      yield
    rescue Omni::KeycloakAdminClient::Conflict
      raise InvitationError, :account_exists
    rescue Omni::KeycloakAdminClient::PasswordRejected
      raise InvitationError.new(:password_rejected, 'Password policy not met')
    rescue Omni::KeycloakAdminClient::Error, KeyError, URI::Error => e
      Rails.logger.warn("[Omni::InvitationLink] invitation #{@invitation.id}: #{e.message}")
      raise InvitationError, :sign_in_unavailable
    end

    def existing_account?
      account = @keycloak.find_by_email(@invitation.email)
      return false unless account

      # Made by a link before (lost answer, or an invitation deleted since) and never used: let it sign in.
      remember!(account.id) if !account.email_verified && !Omni::Invitation.email_in_use?(@invitation.email)
      true
    end

    def refuse_taken_email!
      raise InvitationError, :invitation_expired if !by_email? && Omni::Invitation.email_in_use?(@invitation.email)
    end

    def remember!(keycloak_id)
      @invitation.update!(keycloak_user_id: keycloak_id)
    end

    def by_email?
      @invitation.delivery == 'email'
    end
  end
end
