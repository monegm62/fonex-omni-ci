# frozen_string_literal: true

# The public API reads its lists by id: company, then the filter, then the id, so a page costs the same
# however large the tables are. They are on `id + 0` because Omni::PublicApi::Page sorts by it: sorting by
# `id`, PostgreSQL may walk the primary key and read past every newer row of the other companies.
class IndexPublicApiLists < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  INDEXES = [
    ['public.contacts', 'account_id, (id + 0)', 'idx_omni_contacts_api_page'],
    ['public.conversations', 'account_id, (id + 0)', 'idx_omni_conversations_api_page'],
    ['public.conversations', 'account_id, status, (id + 0)', 'idx_omni_conversations_api_status_page'],
    ['omni.tickets', 'account_id, (id + 0)', 'idx_omni_tickets_api_page'],
    ['omni.tickets', 'account_id, status, (id + 0)', 'idx_omni_tickets_api_status_page']
  ].freeze

  def up
    without_time_limit do
      INDEXES.each do |table, columns, name|
        remove_index table, name: name, algorithm: :concurrently if left_invalid?(table, name)
        add_index table, columns, name: name, algorithm: :concurrently, if_not_exists: true
      end
    end
  end

  def down
    without_time_limit do
      INDEXES.each { |table, _, name| remove_index table, name: name, algorithm: :concurrently, if_exists: true }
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
