# frozen_string_literal: true

# Who answered a campaign, and whom we left out: counted for its page without reading every person.
class IndexCampaignRepliesAndFailures < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  INDEXES = {
    'idx_omni_camp_rec_replied' => ['omni.campaign_recipients', :campaign_id, 'replied_at IS NOT NULL'],
    'idx_omni_camp_rec_failed' => ['omni.campaign_recipients', %i[campaign_id error_code], "status = 'failed'"]
  }.freeze

  def up
    without_time_limit do
      INDEXES.each do |name, (table, columns, condition)|
        remove_index table, name: name, algorithm: :concurrently if left_invalid?(table, name)
        add_index table, columns, where: condition, name: name, algorithm: :concurrently, if_not_exists: true
      end
    end
  end

  def down
    without_time_limit do
      INDEXES.each { |name, (table, _, _)| remove_index table, name: name, algorithm: :concurrently, if_exists: true }
    end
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

  # What a cancelled run leaves behind. It has the name, and is used for nothing.
  def left_invalid?(table, name)
    index = connection.quote("#{table.split('.').first}.#{name}")
    select_value("SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(#{index}) AND NOT indisvalid").present?
  end
end
