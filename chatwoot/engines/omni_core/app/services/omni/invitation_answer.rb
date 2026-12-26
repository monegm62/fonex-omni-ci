# frozen_string_literal: true

module Omni
  # What the invited person does after signing in: show the link, accept, reject.
  class InvitationAnswer
    def initialize(user:, claims:, request: nil)
      @user = user
      @claims = claims
      @request = request
    end

    # Ties the invitation to this person, who presented its token. Needed when the e-mail is not verified.
    def claim!(token)
      invitation = Omni::Invitation.find_by_token(token) || raise(InvitationError, :invitation_expired)
      raise InvitationError, :wrong_email unless invitation.email == @claims[:email]

      # One link, one person: a second one finds it used.
      taken = Omni::Invitation.usable.where(id: invitation.id, token_digest: invitation.token_digest, claimed_user_id: [nil, @user.id])
                              .update_all(claimed_user_id: @user.id, updated_at: Time.current)
      raise InvitationError, :invitation_expired if taken.zero?

      invitation.reload
    end

    # The membership exists from here on, and not before.
    def accept!(invitation)
      reactivated = false
      decide!(invitation, 'accepted') do
        membership = Omni::WorkspaceMembership.find_or_initialize_by(account_id: invitation.account_id, user_id: @user.id)
        # Someone who is a member by now keeps the role an Admin gave since.
        next if membership.persisted? && !membership.removed?

        raise InvitationError, :seats_limit_reached if Omni::License.for_account(invitation.account_id).users_full?

        refused = Omni::InstallationLicence.refusal(:users)
        raise InvitationError, refused if refused

        reactivated = membership.persisted?
        membership.update!(role: invitation.role, removed_at: nil, removed_by_id: nil)
        Omni::MemberActions.new(account: invitation.account, actor: @user).sync_account_user!(@user, invitation.role)
      end
      return invitation unless reactivated

      Omni::AccessInvalidation.publish!(account_id: invitation.account_id, user_id: @user.id, reason: 'reactivated')
      invitation
    end

    def reject!(invitation)
      decide!(invitation, 'rejected')
    end

    private

    # Same lock order as MemberActions: the workspace, then the invitation. Everything is checked
    # again under the locks, so a second answer, a resend, a delete or a removed inviter ends it.
    def decide!(invitation, state)
      ActiveRecord::Base.transaction do
        invitation.account.lock!('FOR NO KEY UPDATE')
        open = Omni::Invitation.uncached do
          Omni::Invitation.usable.visible_to(@user, @claims).lock.find_by(id: invitation.id)
        end
        raise InvitationError, :invitation_expired unless open

        yield if block_given?
        invitation.reload.update!(state: state, decided_at: Time.current, claimed_user_id: @user.id,
                                  accepted_user_id: state == 'accepted' ? @user.id : nil)
        audit!(invitation)
      end
      invitation
    end

    def audit!(invitation)
      Omni::AuditLog.record!(
        action: "invitation.#{invitation.state}", actor_user_id: @user.id, account_id: invitation.account_id,
        target_type: 'Omni::Invitation', target_id: invitation.id,
        metadata: { email: invitation.email, role: invitation.role }, request: @request
      )
    end
  end
end
