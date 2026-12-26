# frozen_string_literal: true

# Who got the private answer to a comment, by the id that person has in Messenger or Instagram chats.
class AddDmRecipientToOmniSocialComments < ActiveRecord::Migration[7.0]
  disable_ddl_transaction!

  TABLE = 'omni.social_comments'
  INDEX = 'idx_omni_social_comments_dm_waiting'

  def up
    add_column TABLE, :dm_recipient_id, :string, if_not_exists: true
    add_column TABLE, :dm_noted_at, :datetime, if_not_exists: true
    without_time_limit do
      remove_index TABLE, name: INDEX, algorithm: :concurrently if left_invalid?
      add_index TABLE, %i[account_id dm_recipient_id], name: INDEX, algorithm: :concurrently, if_not_exists: true,
                                                       where: 'dm_recipient_id IS NOT NULL AND dm_noted_at IS NULL'
    end
  end

  def down
    without_time_limit { remove_index TABLE, name: INDEX, algorithm: :concurrently, if_exists: true }
    remove_column TABLE, :dm_noted_at, if_exists: true
    remove_column TABLE, :dm_recipient_id, if_exists: true
  end

  private

  # A request may take 14 seconds (config/database.yml); an index on a large table takes longer.
  def without_time_limit
    limit = select_value('SHOW statement_timeout')
    execute('SET statement_timeout = 0')
    yield
  ensure
    execute("SET statement_timeout = #{connection.quote(limit)}") if limit
  end

  # What a cancelled run leaves behind has the name and is used for nothing.
  def left_invalid?
    select_value("SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('omni.#{INDEX}') AND NOT indisvalid").present?
  end
end
