# frozen_string_literal: true

module Omni
  # A refused invitation step. The web app translates the code.
  class InvitationError < StandardError
    REFUSALS = {
      forbidden: [:forbidden, "Requires at least 'admin' role"],
      not_configured: [:service_unavailable, 'Inviting is not set up on this server'],
      fill_all_fields: [:unprocessable_entity, 'Fill all fields'],
      invalid_email: [:unprocessable_entity, 'Please enter a valid email address'],
      invalid_role: [:unprocessable_entity, 'Select a role'],
      cannot_invite_self: [:unprocessable_entity, 'You cannot invite yourself'],
      email_already_exists: [:unprocessable_entity, 'Email already exists'],
      email_already_invited: [:unprocessable_entity, 'Email already invited'],
      not_pending: [:unprocessable_entity, 'This invitation was already answered'],
      too_many_invitations: [:too_many_requests, 'Too many invitations. Try again later.'],
      invitation_expired: [:gone, 'This link has expired'],
      wrong_email: [:unprocessable_entity, 'Invites can only be redeemed by the exact email address to which they were sent.'],
      account_exists: [:conflict, 'Log in'],
      password_rejected: [:unprocessable_entity, 'Enter at least 8 characters'],
      admin_exists: [:unprocessable_entity, 'This workspace already has an Admin'],
      smtp_required: [:unprocessable_entity, 'Set up e-mail (SMTP) on this server to invite people.'],
      seats_limit_reached: [:unprocessable_entity, 'Users seats Limit Reached'],
      licence_ended: [:unprocessable_entity, Omni::InstallationLicence::MESSAGES[:licence_ended]],
      licence_seats_full: [:unprocessable_entity, Omni::InstallationLicence::MESSAGES[:licence_seats_full]],
      companies_limit_reached: [:unprocessable_entity, Omni::InstallationLicence::MESSAGES[:companies_limit_reached]],
      channels_limit_reached: [:unprocessable_entity, Omni::InstallationLicence::MESSAGES[:channels_limit_reached]],
      workspace_suspended: [:unprocessable_entity, 'Account Suspended'],
      sign_in_unavailable: [:service_unavailable, 'The sign-in service is not available. Try again later.']
    }.freeze

    attr_reader :code

    def initialize(code, message = nil)
      @code = code
      super(message || REFUSALS.fetch(code).last)
    end

    def http_status
      REFUSALS.fetch(code).first
    end
  end
end
