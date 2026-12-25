# frozen_string_literal: true

module Omni
  class OidcIdentity < ApplicationRecord
    self.table_name = 'omni.oidc_identities'

    ROLES = %w[admin supervisor agent collaborator].freeze
    LOCALES = %w[en ar].freeze

    belongs_to :user, class_name: '::User'

    validates :issuer, presence: true
    validates :subject, presence: true, uniqueness: { scope: :issuer }
    validates :user_id, uniqueness: true
    # The last Keycloak role, nil when the account has none. It gives no access (Omni::Rbac.effective_role).
    validates :omni_role, inclusion: { in: ROLES }, allow_nil: true
    validates :preferred_locale, inclusion: { in: LOCALES }

    after_save :mark_collaborator_presence
    after_commit :mark_collaborator_presence

    private

    def mark_collaborator_presence
      return unless omni_role == 'collaborator' && Omni::Rbac.keycloak_ceiling?

      ::AccountUser.where(user_id: user_id).pluck(:account_id).each { |id| Omni::CollaboratorPresence.mark!(id) }
    end
  end
end
