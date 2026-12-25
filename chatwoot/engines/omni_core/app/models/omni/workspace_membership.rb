# frozen_string_literal: true

module Omni
  class WorkspaceMembership < ApplicationRecord
    self.table_name = 'omni.workspace_memberships'

    ROLES = %w[admin supervisor agent collaborator].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :user, class_name: '::User'

    validates :role, inclusion: { in: ROLES }
    validates :user_id, uniqueness: { scope: :account_id }

    # Marked before and after the commit, so no reader can put "none" back in between.
    after_save :mark_collaborator_presence
    after_commit :mark_collaborator_presence

    # A removed membership stays as a mark (Phase 11 S1): it grants no access
    # and sign-in must never re-add it. Only an Admin re-invite clears the mark.
    scope :active, -> { where(removed_at: nil) }
    scope :removed, -> { where.not(removed_at: nil) }

    # Last-Admin guard (Phase 11 S1): true when this membership is the
    # workspace's only active Admin. Callers that demote or remove must
    # check it while holding the workspace row lock (MembersController),
    # otherwise two Admins demoting each other at once leave zero Admins.
    def self.last_admin?(membership)
      return false unless membership.role == 'admin'

      ActiveRecord::Base.uncached do
        active.where(account_id: membership.account_id, role: 'admin').count <= 1
      end
    end

    # Users who act as Collaborator in the workspace (Rbac.effective_role).
    def self.collaborator_users(account_id)
      stored = active.where(account_id: account_id, role: 'collaborator').select(:user_id)
      return ::User.where(id: stored) unless Omni::Rbac.keycloak_ceiling?

      capped = Omni::OidcIdentity.where(omni_role: 'collaborator',
                                        user_id: ::AccountUser.where(account_id: account_id).select(:user_id)).select(:user_id)
      ::User.where("users.id IN (#{stored.to_sql} UNION #{capped.to_sql})")
    end

    def self.collaborator?(account_id, user_id)
      collaborator_users(account_id).exists?(id: user_id)
    end

    # False for a removed member or a Collaborator. An account user without any
    # membership may still own conversations.
    def self.may_own_conversations?(account_id, user_id)
      membership = find_by(account_id: account_id, user_id: user_id)
      return ::AccountUser.exists?(account_id: account_id, user_id: user_id) unless membership

      !membership.removed? && !collaborator?(account_id, user_id)
    end

    def removed?
      removed_at.present?
    end

    private

    def mark_collaborator_presence
      # Any role: also when a Collaborator becomes an agent, or is capped by Rbac.keycloak_ceiling?.
      Omni::CollaboratorPresence.mark!(account_id)
    end
  end
end
