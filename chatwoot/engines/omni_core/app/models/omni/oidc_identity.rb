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
    validates :omni_role, inclusion: { in: ROLES }
    validates :preferred_locale, inclusion: { in: LOCALES }
  end
end
