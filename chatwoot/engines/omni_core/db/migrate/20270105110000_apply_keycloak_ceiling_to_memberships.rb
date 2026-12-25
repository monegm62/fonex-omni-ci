# frozen_string_literal: true

# ADR 0009 (2026-12-25): the membership role becomes the only role. Until now a person acted with
# the lower of the membership role and the Keycloak role, so that lower role is stored once here and
# nobody gains rights when the cap goes. Someone who never signed in has no known Keycloak role:
# their membership keeps the role the Admin gave.
class ApplyKeycloakCeilingToMemberships < ActiveRecord::Migration[7.0]
  RANKS = "(VALUES ('collaborator', 1), ('agent', 2), ('supervisor', 3), ('admin', 4))"

  def up
    lowered = select_all(lower_roles_sql).to_a
    say "lowered #{lowered.size} membership role(s) to the Keycloak role in force"
    lowered.pluck('account_id').uniq.each do |account_id|
      next if select_value("SELECT 1 FROM omni.workspace_memberships WHERE account_id = #{Integer(account_id)} " \
                           "AND role = 'admin' AND removed_at IS NULL LIMIT 1")

      say "workspace #{account_id} has no Admin left"
    end
  end

  # The old roles are in the audit rows (reason: ceiling_removed).
  def down; end

  private

  def lower_roles_sql
    <<~SQL.squish
      WITH lowered AS (
        SELECT m.id, m.account_id, m.user_id, m.role AS old_role, i.omni_role AS new_role
        FROM omni.workspace_memberships m
        JOIN omni.oidc_identities i ON i.user_id = m.user_id
        JOIN #{RANKS} AS held(role, rank) ON held.role = m.role
        JOIN #{RANKS} AS cap(role, rank) ON cap.role = i.omni_role
        WHERE m.removed_at IS NULL AND cap.rank < held.rank
        FOR UPDATE OF m
      ), changed AS (
        UPDATE omni.workspace_memberships m SET role = l.new_role, updated_at = NOW() FROM lowered l WHERE m.id = l.id
      ), account_roles AS (
        UPDATE public.account_users au SET role = 0, updated_at = NOW() FROM lowered l
        WHERE au.account_id = l.account_id AND au.user_id = l.user_id
      ), unroutable AS (
        UPDATE omni.workgroup_members wm SET routable = FALSE FROM lowered l, omni.workgroups w
        WHERE l.new_role = 'collaborator' AND w.account_id = l.account_id AND wm.workgroup_id = w.id AND wm.user_id = l.user_id
      ), audited AS (
        INSERT INTO omni.audit_logs (account_id, action, target_type, target_id, metadata, created_at)
        SELECT l.account_id, 'member.role_changed', 'Omni::WorkspaceMembership', l.id::text,
               jsonb_build_object('user_id', l.user_id, 'email', u.email, 'old_role', l.old_role, 'new_role', l.new_role,
                                  'reason', 'ceiling_removed'), NOW()
        FROM lowered l JOIN public.users u ON u.id = l.user_id
      )
      SELECT account_id, user_id, new_role FROM lowered ORDER BY account_id, user_id
    SQL
  end
end
