# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../../db/migrate/20270110000001_widen_message_ids'

# A 32-bit number ends at 2,147,483,647. The product writes that many messages in some months.
RSpec.describe WidenMessageIds do
  let(:connection) { ActiveRecord::Base.connection }
  let(:account) { create(:account) }
  let(:conversation) { create(:conversation, account: account) }
  let(:above) { 3_000_000_000 }

  def message(id)
    create(:message, id: id, account: account, inbox: conversation.inbox, conversation: conversation, message_type: :incoming)
  end

  it 'leaves no column of any service that holds a message id in 32 bits' do
    narrow = connection.select_values(<<~SQL.squish)
      SELECT table_schema || '.' || table_name || '.' || column_name FROM information_schema.columns
      WHERE data_type IN ('integer', 'smallint') AND table_schema NOT IN ('pg_catalog', 'information_schema')
        AND (column_name ~ 'message_ids?$' OR (table_name IN ('messages', 'messages_fts') AND column_name IN ('id', 'message_id'))
             OR column_name IN ('record_id', 'primary_actor_id', 'secondary_actor_id', 'chatwoot_record_id'))
    SQL

    expect(narrow).to be_empty
    expect(connection.select_value("SELECT data_type::text FROM pg_sequences WHERE sequencename = 'messages_id_seq'")).to eq('bigint')
  end

  it 'stores, finds and answers with a message above 32 bits, also with a file, a view and a quoted message' do
    first = message(above)
    second = message(above + 1)
    file = second.attachments.create!(account: account, file_type: :image, external_url: 'https://files.example.test/a.png')

    expect(file.reload.message).to eq(second)
    expect(conversation.messages.find(above)).to eq(first)
    expect(MessageFinder.new(conversation, { after: above }).perform.map(&:id)).to eq([above + 1])
    expect(MessageFinder.new(conversation, { before: above + 1 }).perform.map(&:id)).to include(above)
    second.update!(content_attributes: { in_reply_to: above })
    expect(second.reload.content_attributes[:in_reply_to]).to eq(above)
    expect(connection.select_values("SELECT message_id FROM analytics.messages_fts WHERE conversation_id = #{conversation.id}"))
      .to include(above, above + 1)
  end

  it 'keeps the numbers going up after 32 bits are full' do
    # A sequence is not put back with the test: later tests, and going back to 32 bits, would meet the large number.
    before = connection.select_value('SELECT last_value FROM public.messages_id_seq')
    connection.execute("SELECT setval('public.messages_id_seq', 2147483647)")

    expect(create(:message, account: account, inbox: conversation.inbox, conversation: conversation).id).to eq(2_147_483_648)
  ensure
    connection.execute("SELECT setval('public.messages_id_seq', #{before})") if before
  end

  describe 'on a server with many messages' do
    let(:migration) { described_class.new }

    before { allow(migration).to receive(:estimated_rows).and_return(42_000_000) }

    it 'stops before it changes anything, and says how long it takes and how to allow it' do
      expect(migration).not_to receive(:change)

      expect { migration.up }.to raise_error(/about 100 minutes.*Nothing was changed.*omni\.long_migration = 'yes'/m)
    end

    it 'runs once the administrator allowed it' do
      connection.execute("SET LOCAL omni.long_migration = 'yes'")
      expect(migration).to receive(:change).with('bigint')

      migration.up
    end
  end

  it 'counts by size while PostgreSQL has no estimate, and lets a small table through' do
    expect(described_class.new.send(:estimated_rows)).to be_between(0, 100_000)
  end
end
