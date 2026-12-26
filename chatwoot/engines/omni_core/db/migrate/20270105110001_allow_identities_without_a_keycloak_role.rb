# frozen_string_literal: true

# A Keycloak account needs no omni_* role any more (ADR 0009, 2026-12-25).
class AllowIdentitiesWithoutAKeycloakRole < ActiveRecord::Migration[7.0]
  def up
    change_column_null 'omni.oidc_identities', :omni_role, true
  end

  def down
    # The older code caps every workspace role with this one: the lowest role gives nobody more.
    execute "UPDATE omni.oidc_identities SET omni_role = 'collaborator' WHERE omni_role IS NULL"
    change_column_null 'omni.oidc_identities', :omni_role, false
  end
end
