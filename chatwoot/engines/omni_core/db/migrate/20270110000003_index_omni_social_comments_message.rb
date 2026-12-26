# frozen_string_literal: true

# The nightly clean-up empties the comments of the messages it deletes, a page at a time.
class IndexOmniSocialCommentsMessage < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  NAME = 'idx_omni_social_comments_message'

  def up
    limit = select_value('SHOW statement_timeout')
    execute('SET statement_timeout = 0')
    # A run that was cancelled leaves an index that has the name and is used for nothing.
    invalid = select_value("SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('omni.#{NAME}') AND NOT indisvalid")
    remove_index 'omni.social_comments', name: NAME, algorithm: :concurrently if invalid
    add_index 'omni.social_comments', :message_id, where: 'message_id IS NOT NULL', name: NAME, algorithm: :concurrently, if_not_exists: true
  ensure
    execute("SET statement_timeout = #{connection.quote(limit)}") if limit
  end

  def down
    remove_index 'omni.social_comments', name: NAME, algorithm: :concurrently, if_exists: true
  end
end
