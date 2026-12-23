# frozen_string_literal: true

require_relative '../../../omni_spec_helper'
require Omni::Engine.root.join('db/migrate/20261228000002_fix_arabic_article_in_normalize_arabic_text.rb').to_s

# The first version of the function replaced the article (and the space before
# it) with the byte 0x01. Full-text search did not notice, because Postgres
# splits words on that byte; the function's own text, and so LIKE and equality
# on analytics.messages_fts.normalized_content, did.
RSpec.describe 'analytics.normalize_arabic_text' do
  let(:conn) { ActiveRecord::Base.connection }

  def normalize(input)
    conn.select_value("SELECT analytics.normalize_arabic_text(#{conn.quote(input)})")
  end

  {
    'الفاتورة' => 'فاتوره',
    'فاتورة' => 'فاتوره',
    'أريد متابعة الفَاتُورَة الآن' => 'اريد متابعه فاتوره ان',
    "السطر\nالثاني" => "سطر\nثاني",
    'Hello الــعَميل' => 'hello عميل',
    'قال' => 'قال'
  }.each do |input, expected|
    it "turns #{input.inspect} into #{expected.inspect}, with no control characters" do
      output = normalize(input)

      expect(output).to eq(expected)
      expect(output).not_to match(/[\u0001-\u0008]/)
    end
  end

  it 'turns NULL into an empty string and stays immutable' do
    expect(normalize(nil)).to eq('')
    volatility = conn.select_value("SELECT provolatile FROM pg_proc WHERE oid = 'analytics.normalize_arabic_text(text)'::regprocedure")
    expect(volatility).to eq('i')
  end

  # A session caches the index expression with the function's body inlined, and
  # replacing the function does not refresh it. Touching the index does (also on
  # rollback), as a reconnect would.
  def swap_function(direction)
    migration = FixArabicArticleInNormalizeArabicText.new
    migration.suppress_messages { migration.public_send(direction) }
    conn.execute('ALTER INDEX public.idx_omni_messages_fts_ar_en SET (fastupdate = on)')
  end

  # The migration leaves idx_omni_messages_fts_ar_en alone: a row indexed with
  # the old result has the same tokens, so it must still be found through it.
  it 'finds a message indexed by the old function through the index, without a rebuild' do
    swap_function(:down)
    expect(normalize('متابعة الفاتورة')).to eq("متابعه\u0001فاتوره")

    account = Account.create!(name: 'Arabic Index')
    channel = Channel::WebWidget.create!(account: account, website_url: 'https://arabic.example.test')
    inbox = Inbox.create!(account: account, name: 'Webchat', channel: channel)
    contact = Contact.create!(account: account, name: 'Client', email: 'arabic.index@example.test')
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(6))
    conversation = Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
    message = Message.create!(account: account, inbox: inbox, conversation: conversation, message_type: :incoming,
                              content: 'أريد متابعة الفَاتُورَة')

    swap_function(:up)
    # Only the GIN index can serve this predicate as a bitmap scan.
    conn.execute('SET LOCAL enable_seqscan = off')
    conn.execute('SET LOCAL enable_indexscan = off')

    %w[فاتورة الفاتورة].each do |word|
      sql = <<~SQL.squish
        SELECT m.id FROM public.messages m
        WHERE m.content IS NOT NULL AND m.content <> ''
          AND #{Omni::Reports::TextSearchService::INDEX_TSVECTOR_SQL}
              @@ plainto_tsquery('simple', analytics.normalize_arabic_text(#{conn.quote(word)}))
      SQL
      expect(conn.select_values("EXPLAIN #{sql}").join("\n")).to include('idx_omni_messages_fts_ar_en')
      expect(conn.select_values(sql)).to eq([message.id])
    end

    view_matches = conn.select_values(
      "SELECT message_id FROM analytics.messages_fts WHERE normalized_content LIKE '%متابعه فاتوره%'"
    )
    expect(view_matches).to eq([message.id])
  end
end
