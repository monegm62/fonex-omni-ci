# frozen_string_literal: true

module Omni
  class IdentityMapper
    class MappingError < StandardError; end

    SYNC_TTL = 5.minutes

    def initialize(
      jit_provision: ActiveModel::Type::Boolean.new.cast(ENV.fetch('OMNI_OIDC_JIT_PROVISION', true)),
      default_workspace_id: ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    )
      @jit_provision = jit_provision
      @default_workspace_id = default_workspace_id.presence&.to_i
    end

    # Maps verified Keycloak OIDC claims onto a Chatwoot ::User and Omni::OidcIdentity.
    # Enforces verified email, explicit omni_* role, and read-only fast path within SYNC_TTL.
    def resolve!(claims)
      validate_claims!(claims)

      identity = Omni::OidcIdentity.includes(:user).find_by(issuer: claims[:issuer], subject: claims[:subject])
      return [identity.user, identity] if identity && sync_fresh?(identity, claims)

      ActiveRecord::Base.transaction do
        user = identity ? identity.user : find_or_provision_user!(claims)
        sync_user_profile!(user, claims)
        identity = upsert_identity!(identity, user, claims)
        ensure_workspace_membership!(user, claims[:role])

        [user, identity]
      end
    end

    private

    def validate_claims!(claims)
      raise MappingError, 'No Fonex Omni role assigned to this account' if claims[:role].blank?
      raise MappingError, 'Email address must be verified before signing in' unless claims[:email_verified] == true
    end

    def sync_fresh?(identity, claims)
      return false unless identity.last_synced_at && identity.last_synced_at > SYNC_TTL.ago
      return false unless identity.omni_role == claims[:role]

      user = identity.user
      return false if claims[:name].present? && (user.name != claims[:name] || user.display_name != claims[:name])

      Omni::WorkspaceMembership.active.exists?(user_id: user.id)
    end

    def find_or_provision_user!(claims)
      existing = ::User.where('LOWER(email) = ?', claims[:email].downcase).first
      return existing if existing

      raise MappingError, 'User is not provisioned and JIT provisioning is disabled' unless @jit_provision

      Omni::UserProvisioner.find_or_create!(email: claims[:email], name: claims[:name])
    end

    def sync_user_profile!(user, claims)
      updates = {}
      updates[:name] = claims[:name] if claims[:name].present? && user.name != claims[:name]
      updates[:display_name] = claims[:name] if claims[:name].present? && user.display_name != claims[:name]
      user.update!(updates) if updates.any?
    end

    def upsert_identity!(identity, user, claims)
      identity ||= Omni::OidcIdentity.find_or_initialize_by(user_id: user.id)
      return identity unless identity_needs_sync?(identity, claims)

      now = Time.current
      identity.assign_attributes(
        issuer: claims[:issuer],
        subject: claims[:subject],
        omni_role: claims[:role],
        last_login_at: now,
        last_synced_at: now
      )
      identity.save!
      identity
    end

    def identity_needs_sync?(identity, claims)
      identity.new_record? ||
        identity.issuer != claims[:issuer] ||
        identity.subject != claims[:subject] ||
        identity.omni_role != claims[:role] ||
        identity.last_synced_at.nil? ||
        identity.last_synced_at <= SYNC_TTL.ago
    end

    def ensure_workspace_membership!(user, omni_role)
      # A removed membership is a mark, not a gap to fill (Phase 11 S1): the
      # workspace is dropped from the targets even when it is the default
      # workspace or an AccountUser row still points at it.
      accounts = resolve_target_accounts(user).reject { |account| removed_membership?(account, user) }
      raise MappingError, 'User is not assigned to any workspace' if accounts.empty?

      accounts.each do |account|
        sync_account_membership!(account, user, omni_role)
      end
    end

    def resolve_target_accounts(user)
      accounts = user.accounts.to_a
      return accounts unless accounts.empty?
      # A user removed from any workspace never falls back into the default
      # workspace (Phase 11 S1 review), even when the default workspace is
      # a different one from the workspace they were removed from.
      return [] if Omni::WorkspaceMembership.removed.exists?(user_id: user.id)
      return [] unless @default_workspace_id

      default_account = ::Account.find_by(id: @default_workspace_id)
      default_account ? [default_account] : []
    end

    # Roles are per workspace, the token role is per user: the token may only
    # seed the role of a membership created here. An existing membership keeps
    # its role, and an existing Chatwoot administrator is never demoted. At request
    # time the token role caps the membership role (Omni::Rbac.effective_role).
    def removed_membership?(account, user)
      Omni::WorkspaceMembership.removed.exists?(account_id: account.id, user_id: user.id)
    end

    def sync_account_membership!(account, user, omni_role)
      membership = Omni::WorkspaceMembership.find_or_initialize_by(account_id: account.id, user_id: user.id)
      # Lock before the removed? check, so a removal committing now is seen and AccountUser is not recreated.
      membership.lock! if membership.persisted?
      return if membership.persisted? && membership.removed?

      new_membership = membership.new_record?
      workspace_role = new_membership ? omni_role : membership.role
      cw_role = workspace_role == 'admin' ? 'administrator' : 'agent'

      account_user = ::AccountUser.find_or_initialize_by(account_id: account.id, user_id: user.id)
      if account_user.new_record? || (new_membership && cw_role == 'administrator' && !account_user.administrator?)
        account_user.role = cw_role
        account_user.save!
      end

      return unless new_membership

      membership.role = omni_role
      membership.save!
    end
  end
end
