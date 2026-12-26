# frozen_string_literal: true

module Omni
  # What an Admin does with the invitations of one workspace. Like MemberActions it locks the
  # workspace row first and then checks again that the actor is still an Admin.
  class InvitationActions
    # The raw link leaves only in :link mode, once. In :email mode only the mailbox gets it.
    Sent = Struct.new(:invitation, :email_sent, :link, keyword_init: true)

    SENT_ACTIONS = %w[invitation.created invitation.resent].freeze
    RESEND_PAUSE = 60.seconds

    def self.missing_settings
      Omni::KeycloakAdminClient.missing_settings + (ENV['FRONTEND_URL'].blank? ? ['FRONTEND_URL'] : [])
    end

    def self.delivery(account = nil)
      ENV['SMTP_ADDRESS'].present? || Omni::MailServer.for(account, credential: true) ? 'email' : 'link'
    end

    # as_owner: the installation controller invites an Admin without being a member (ADR 0012).
    def initialize(account:, actor:, request: nil, as_owner: false)
      @account = account
      @actor = actor
      @request = request
      @as_owner = as_owner
    end

    # With a second company on the installation the copy link is refused: its Admin could open it
    # and hold an account under someone else's e-mail (blueprint Q3).
    def self.copy_link_refused?(companies = ::Account.count, account: nil)
      delivery(account) == 'link' && companies > 1
    end

    # The owner's Admin invitation: a waiting one for this address is renewed.
    def invite_admin!(email:, name:)
      ensure_configured!
      send_out do
        raise InvitationError, :email_already_exists if member?(email)
        raise InvitationError, :admin_exists if Omni::WorkspaceMembership.active.exists?(account_id: @account.id, role: 'admin')

        invitation = Omni::Invitation.pending.find_or_initialize_by(account_id: @account.id, email: email)
        ensure_seat!(email)
        raise InvitationError, :too_many_invitations if invitation.persisted? && invitation.last_sent_at > RESEND_PAUSE.ago

        action = invitation.persisted? ? 'invitation.resent' : 'invitation.created'
        invitation.assign_attributes(full_name: name, role: 'admin')
        [invitation, action]
      end
    end

    # Answers the same for every e-mail that is not in this workspace: it never asks Keycloak
    # and never says that the person is known elsewhere.
    def create!(email:, name:, role:)
      ensure_configured!
      send_out do
        raise InvitationError, :email_already_exists if member?(email)

        invitation = Omni::Invitation.pending.find_or_initialize_by(account_id: @account.id, email: email)
        raise InvitationError, :email_already_invited if invitation.persisted? && !invitation.expired?

        ensure_seat!(email)
        invitation.assign_attributes(full_name: name, role: role)
        [invitation, 'invitation.created']
      end
    end

    def resend!(invitation)
      ensure_configured!
      send_out do
        lock_pending!(invitation)
        raise InvitationError, :too_many_invitations if invitation.last_sent_at > RESEND_PAUSE.ago

        # An expired one holds no seat any more: there may be none left.
        ensure_seat!(invitation.email) if invitation.expired?
        [invitation, 'invitation.resent']
      end
    end

    def update!(invitation, attrs)
      as_admin do
        lock_pending!(invitation)
        before = invitation.slice(:full_name, :role)
        invitation.update!(attrs)
        changed = invitation.slice(:full_name, :role) != before
        audit!('invitation.updated', invitation, old_role: before['role']) if changed
      end
      invitation
    end

    # Deleting is how an invitation is revoked. The audit log keeps the history.
    def delete!(invitation)
      as_admin do
        invitation.lock!
        raise InvitationError, :not_pending if invitation.state == 'accepted'

        invitation.destroy!
        audit!('invitation.deleted', invitation)
      end
    end

    private

    def ensure_seat!(email)
      waiting = Omni::Invitation.usable.where(account_id: @account.id).where.not(email: email).count
      raise InvitationError, :seats_limit_reached if Omni::License.for_account(@account.id).users_full?(waiting: waiting)

      refused = Omni::InstallationLicence.refusal(:users) do
        Omni::Invitation.usable.where.not(account_id: @account.id, email: email).count
      end
      raise InvitationError, refused if refused
    end

    def ensure_configured!
      raise InvitationError, :smtp_required if self.class.copy_link_refused?(account: @account)

      missing = self.class.missing_settings
      return if missing.empty?

      raise InvitationError.new(:not_configured, "Inviting is not set up on this server. Missing: #{missing.join(', ')}")
    end

    def as_admin
      ActiveRecord::Base.transaction do
        @account.lock!('FOR NO KEY UPDATE')
        raise InvitationError, :forbidden unless may_invite?
        raise InvitationError, :workspace_suspended unless @account.active?

        yield
      end
    end

    def may_invite?
      return Omni::Installation.owner?(@actor) if @as_owner

      Omni::WorkspaceMembership.uncached do
        Omni::WorkspaceMembership.active.exists?(account_id: @account.id, user_id: @actor.id, role: 'admin')
      end
    end

    def send_out
      token = nil
      invitation = as_admin do
        found, action = yield
        check_quota!
        token = found.issue_token(inviter: @actor, delivery: self.class.delivery(@account))
        found.save!
        audit!(action, found)
        found
      end
      deliver(invitation, "#{ENV.fetch('FRONTEND_URL').delete_suffix('/')}/app/invitation##{token}")
    end

    # After the commit, and not in a job: a job would keep the raw token in Redis.
    def deliver(invitation, link)
      return Sent.new(invitation: invitation, email_sent: false, link: link) if invitation.delivery == 'link'

      # At debug level Action Mailer writes the whole e-mail, with the link, to the log.
      Rails.logger.silence(Logger::INFO) { Omni::InvitationMailer.with(invitation: invitation, link: link).invite.deliver_now }
      Sent.new(invitation: invitation, email_sent: true)
    rescue StandardError => e
      Rails.logger.warn("[Omni::InvitationActions] e-mail of invitation #{invitation.id} not sent: #{e.class}")
      Sent.new(invitation: invitation, email_sent: false)
    end

    def lock_pending!(invitation)
      invitation.lock!
      raise InvitationError, :not_pending unless invitation.state == 'pending'
    end

    def member?(email)
      Omni::WorkspaceMembership.active.joins(:user).where(account_id: @account.id).exists?(['LOWER(users.email) = ?', email])
    end

    # Counted under the workspace lock and from the audit log, so deleting and inviting again does not reset it.
    def check_quota!
      sent = Omni::AuditLog.where(account_id: @account.id, action: SENT_ACTIONS).where('created_at > ?', 1.hour.ago).count
      raise InvitationError, :too_many_invitations if sent >= ENV.fetch('OMNI_RATE_LIMIT_INVITATIONS', '30').to_i
    end

    def audit!(action, invitation, metadata = {})
      Omni::AuditLog.record!(
        action: action, actor_user_id: @actor.id, account_id: @account.id, target_type: 'Omni::Invitation', target_id: invitation.id,
        metadata: metadata.merge(email: invitation.email, role: invitation.role, delivery: invitation.delivery), request: @request
      )
    end
  end
end
