# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review (2): on a big table the 14 s limit of a statement cancels a concurrent index. PostgreSQL leaves it
# behind, INVALID, and a second run found the name and went on.
RSpec.describe 'Migration: indexes of the public API lists' do
  self.use_transactional_tests = false

  let(:connection) { ActiveRecord::Base.connection }
  let(:migration) do
    file = Dir[Omni::Engine.root.join('db/migrate/*_index_public_api_lists.rb')].sole
    load file
    IndexPublicApiLists.new
  end
  let(:name) { 'idx_omni_contacts_api_page' }

  def valid?(index)
    connection.select_value("SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('public.#{index}')")
  end

  # As a cancelled run leaves it: a unique index that finds two equal rows ends the same way.
  def leave_invalid_index
    account = Account.create!(name: 'Acme Two Rows')
    2.times { |i| Contact.create!(account: account, name: "Row #{i}") }
    connection.execute("DROP INDEX #{name}")
    connection.execute("CREATE UNIQUE INDEX CONCURRENTLY #{name} ON contacts (account_id)")
  rescue ActiveRecord::RecordNotUnique
    Contact.where(account_id: account.id).delete_all
    account.delete
  end

  after { ActiveRecord::Migration.suppress_messages { migration.up } }

  it 'has no time limit while it works, gives it back, and repairs an index that is not valid' do
    leave_invalid_index
    expect(valid?(name)).to be(false)
    limit = connection.select_value('SHOW statement_timeout')
    expect(limit).not_to eq('0')
    during = []
    reader = lambda do |*, payload|
      during << @limit if payload[:sql].match?(/CREATE INDEX/i)
      @limit = payload[:sql][/statement_timeout\s*(?:=|TO)\s*'?(\w+)/i, 1] || @limit
    end
    ActiveSupport::Notifications.subscribed(reader, 'sql.active_record') { ActiveRecord::Migration.suppress_messages { migration.up } }

    expect(during.uniq).to eq(['0'])
    expect(valid?(name)).to be(true)
    expect(connection.select_value("SELECT pg_get_indexdef(to_regclass('public.#{name}'))")).to include('(account_id, ((id + 0)))')
    expect(connection.select_value('SHOW statement_timeout')).to eq(limit)
  end
end
