# frozen_string_literal: true

module Omni
  class WorkspaceMembership < ApplicationRecord
    self.table_name = 'omni.workspace_memberships'

    ROLES = %w[admin supervisor agent collaborator].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :user, class_name: '::User'

    validates :role, inclusion: { in: ROLES }
    validates :user_id, uniqueness: { scope: :account_id }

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

    def removed?
      removed_at.present?
    end
  end
end
