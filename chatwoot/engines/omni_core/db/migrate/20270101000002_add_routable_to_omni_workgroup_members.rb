# frozen_string_literal: true

# Phase 11 P11.2: collaborators belong to workgroups so they can read
# conversations and add Notes in that scope, but they are flagged non-routable
# and must never receive routed conversations or count as Ready (design §6).
class AddRoutableToOmniWorkgroupMembers < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workgroup_members', :routable, :boolean, default: true, null: false
  end

  def down
    remove_column 'omni.workgroup_members', :routable, if_exists: true
  end
end
