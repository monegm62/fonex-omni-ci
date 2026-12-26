# frozen_string_literal: true

# How long quiet hours held a message: that time is not its age, whatever the hours are changed to later.
class AddHoldToOmniStoreEvents < ActiveRecord::Migration[7.0]
  def change
    change_table 'omni.store_events', bulk: true do |t|
      t.datetime :held_since
      t.integer :held_seconds, null: false, default: 0
    end
  end
end
