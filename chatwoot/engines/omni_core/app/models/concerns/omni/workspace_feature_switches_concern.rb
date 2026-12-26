# frozen_string_literal: true

module Omni
  # Switches of a feature, Off by default: only an Admin changes them, and each change is audited.
  module WorkspaceFeatureSwitchesConcern
    # The switch and the audit log action of its change.
    ADMIN_SWITCHES = {
      contact_merge_enabled: 'workspace.contact_merge_switch_updated',
      csat_survey_enabled: 'workspace.csat_survey_updated',
      csat_agent_request_enabled: 'workspace.csat_agent_request_updated',
      comment_rules_enabled: 'workspace.comment_rules_switch_updated',
      store_events_enabled: 'workspace.store_events_switch_updated',
      bot_notice_enabled: 'workspace.bot_notice_switch_updated'
    }.freeze

    def resolved_admin_switches
      ADMIN_SWITCHES.keys.index_with { |key| public_send(key) == true }
    end
  end
end
