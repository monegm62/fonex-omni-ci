# frozen_string_literal: true

require 'digest'

module Omni
  # An offer to join one workspace in one role (Phase 11 S2). Only the digest of its
  # token is stored. "Expired" is not a state: it is a pending row past expires_at.
  class Invitation < ApplicationRecord
    self.table_name = 'omni.invitations'

    STATES = %w[pending accepted rejected].freeze
    DELIVERIES = %w[email link].freeze
    LIFETIME = 24.hours

    belongs_to :account, class_name: '::Account'
    belongs_to :inviter, class_name: '::User', foreign_key: :inviter_user_id, optional: true, inverse_of: false

    validates :email, :full_name, presence: true, length: { maximum: 255 }
    validates :role, inclusion: { in: Omni::WorkspaceMembership::ROLES }
    validates :state, inclusion: { in: STATES }
    validates :delivery, inclusion: { in: DELIVERIES }

    scope :pending, -> { where(state: 'pending') }

    # Still open: not expired, the workspace is active, and the inviter is still an Admin
    # there or is the installation owner. A removed Admin must not leave a door open.
    scope :usable, lambda {
      admins = Omni::WorkspaceMembership.active.where(role: 'admin')
                                        .where('omni.workspace_memberships.account_id = omni.invitations.account_id')
                                        .where('omni.workspace_memberships.user_id = omni.invitations.inviter_user_id')
      owner = Omni::Installation.where('omni.installation.owner_user_id = omni.invitations.inviter_user_id')
      pending.where('omni.invitations.expires_at > ?', Time.current)
             .where(account_id: ::Account.active.select(:id))
             .where(admins.arel.exists.or(owner.arel.exists.and(company_admins.arel.exists.not)))
    }

    # The owner may only give a company its first Admin, never add themselves beside one.
    def self.company_admins
      Omni::WorkspaceMembership.active.where(role: 'admin')
                               .where('omni.workspace_memberships.account_id = omni.invitations.account_id')
    end

    # What a signed-in person may see. The e-mail counts only when Keycloak verified it, and it is
    # the one in the token, never the stored User.email. Otherwise only the invitations whose link
    # this person presented.
    def self.visible_to(user, claims)
      claimed = where(claimed_user_id: user.id)
      claims[:email_verified] == true ? claimed.or(where(email: claims[:email])) : claimed
    end

    def self.digest(token)
      Digest::SHA256.hexdigest(token.to_s)
    end

    # nil for an unknown, used, replaced, deleted or expired token alike.
    def self.find_by_token(token)
      usable.find_by(token_digest: digest(token)) if token.present?
    end

    # Someone already acts under this e-mail, so an account whose e-mail is not proven may not take it.
    def self.email_in_use?(email)
      users = ::User.where('LOWER(email) = ?', email.to_s.downcase).select(:id)
      Omni::OidcIdentity.exists?(user_id: users) || ::AccountUser.exists?(user_id: users) ||
        Omni::WorkspaceMembership.active.exists?(user_id: users)
    end

    # Replaces the token, so an earlier link and an earlier claim stop working. Returns the raw token.
    def issue_token(inviter:, delivery:)
      token = SecureRandom.urlsafe_base64(32)
      assign_attributes(token_digest: self.class.digest(token), delivery: delivery, inviter_user_id: inviter.id,
                        last_sent_at: Time.current, expires_at: LIFETIME.from_now, claimed_user_id: nil)
      token
    end

    def expired?
      state == 'pending' && expires_at <= Time.current
    end

    def status
      expired? ? 'expired' : state
    end
  end
end
