# frozen_string_literal: true

# The report counts breached conversations from the breached targets alone.
class IndexOmniSlaBreaches < ActiveRecord::Migration[7.1]
  def change
    add_index 'omni.sla_targets', %i[account_id settled_at], include: %i[conversation_id workgroup_id user_id],
                                                             where: 'settled_at IS NOT NULL AND breached_at IS NOT NULL',
                                                             name: 'ix_omni_sla_targets_breaches'
  end
end
