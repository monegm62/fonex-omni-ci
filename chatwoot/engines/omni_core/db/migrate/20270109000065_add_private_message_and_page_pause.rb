# frozen_string_literal: true

# Meta's id of the private message sent for a comment, and the pages for which a rule is paused:
# { "<channel config id>": { "reason", "code", "at" } }.
class AddPrivateMessageAndPagePause < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.social_comments', :dm_message_id, :string
    add_column 'omni.comment_rules', :paused_channels, :jsonb, default: {}, null: false
  end
end
