# frozen_string_literal: true

module Omni
  # Single source of truth for workspace role permissions (Phase 11 P11.2, design §6).
  # The 8 original keys (`home`..`view_audit_logs`) keep their exact values for
  # agent, supervisor, and admin; Collaborator reads/notes inside assigned
  # workgroups and works on scoped tickets/contacts, never replying, routing,
  # exporting, or being counted Ready.
  class Rbac
    # Unknown roles evaluate to rank 0 so `at_least?` denies them safely.
    ROLE_RANK = {
      'collaborator' => 1,
      'agent' => 2,
      'supervisor' => 3,
      'admin' => 4
    }.freeze

    ROLES = ROLE_RANK.keys.freeze

    COLLABORATOR_PERMISSIONS = {
      home: false,
      service_desk: true,
      supervisor_hub: false,
      agentic_ai: false,
      setup: false,
      organization: false,
      manage_branding: false,
      view_audit_logs: false,
      inbox_read_scope: true,
      inbox_reply: false,
      inbox_export: false,
      tickets_view_edit: true,
      tickets_create: true,
      tickets_assign: false,
      tickets_delete: false,
      tickets_export: false,
      contacts_view: true,
      contacts_manage: false,
      routable: false,
      workgroup_hours: false,
      system_health_browser: true,
      system_health_backend: false
    }.freeze

    AGENT_PERMISSIONS = {
      home: true,
      service_desk: true,
      supervisor_hub: false,
      agentic_ai: false,
      setup: false,
      organization: false,
      manage_branding: false,
      view_audit_logs: false,
      inbox_read_scope: true,
      inbox_reply: true,
      inbox_export: true,
      tickets_view_edit: true,
      tickets_create: true,
      # Preserved from pre-P11.2 snapshot so no existing Agent right changes.
      tickets_assign: true,
      tickets_delete: false,
      tickets_export: true,
      contacts_view: true,
      contacts_manage: true,
      routable: true,
      workgroup_hours: false,
      system_health_browser: true,
      system_health_backend: false
    }.freeze

    SUPERVISOR_PERMISSIONS = AGENT_PERMISSIONS.merge(
      supervisor_hub: true,
      tickets_delete: true,
      workgroup_hours: true
    ).freeze

    ADMIN_PERMISSIONS = SUPERVISOR_PERMISSIONS.merge(
      agentic_ai: true,
      setup: true,
      organization: true,
      manage_branding: true,
      view_audit_logs: true,
      system_health_backend: true
    ).freeze

    MATRIX = {
      'collaborator' => COLLABORATOR_PERMISSIONS.freeze,
      'agent' => AGENT_PERMISSIONS.freeze,
      'supervisor' => SUPERVISOR_PERMISSIONS.freeze,
      'admin' => ADMIN_PERMISSIONS.freeze
    }.freeze

    NO_PERMISSIONS = COLLABORATOR_PERMISSIONS.transform_values { false }.freeze

    def self.at_least?(role, minimum_role)
      ROLE_RANK.fetch(role.to_s, 0) >= ROLE_RANK.fetch(minimum_role.to_s, 999)
    end

    def self.can?(role, permission)
      MATRIX.fetch(role.to_s, NO_PERMISSIONS)[permission.to_sym] == true
    end

    # The role a person acts with in a workspace is the membership role (ADR 0009, 2026-12-25).
    # No membership, no role. OMNI_KEYCLOAK_ROLE_CEILING=true brings back the older rule, where
    # the Keycloak role caps it: omni-ai and omni-flows ask omni-core, so this is the only switch.
    def self.effective_role(membership_role, token_role)
      return nil if membership_role.blank?
      return membership_role.to_s unless keycloak_ceiling?

      [membership_role, token_role].min_by { |role| ROLE_RANK.fetch(role.to_s, 0) }.presence&.to_s
    end

    def self.keycloak_ceiling?
      ActiveModel::Type::Boolean.new.cast(ENV.fetch('OMNI_KEYCLOAK_ROLE_CEILING', false)) == true
    end

    def self.permissions_for(role)
      MATRIX.fetch(role.to_s, NO_PERMISSIONS).dup
    end
  end
end
