# frozen_string_literal: true

module Omni
  class Rbac
    ROLE_RANK = {
      'agent' => 1,
      'supervisor' => 2,
      'admin' => 3
    }.freeze

    def self.at_least?(role, minimum_role)
      ROLE_RANK.fetch(role.to_s, 0) >= ROLE_RANK.fetch(minimum_role.to_s, 999)
    end

    def self.permissions_for(role)
      {
        home: at_least?(role, 'agent'),
        service_desk: at_least?(role, 'agent'),
        supervisor_hub: at_least?(role, 'supervisor'),
        agentic_ai: at_least?(role, 'admin'),
        setup: at_least?(role, 'admin'),
        organization: at_least?(role, 'admin'),
        manage_branding: at_least?(role, 'admin'),
        view_audit_logs: at_least?(role, 'admin')
      }
    end
  end
end
