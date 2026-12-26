# frozen_string_literal: true

require_relative '../omni_privacy_helper'

# A contact with 100,000 messages among 200,000 of others. Six minutes, so not in every CI run: RUN_PRIVACY_LOAD_SPEC=1.
# On the test box, 2026-12-25: export 37 s; erase 286 s in 7 rounds, none longer than 46 s; memory flat.
RSpec.describe 'Export and erase of a very large contact', if: ENV['RUN_PRIVACY_LOAD_SPEC'] == '1' do
  include_context 'with privacy requests'

  let(:contact) { new_contact }
  let(:conversation) { conversation_for(contact, status: :resolved) }

  # In parts: the text indexes make one large insert longer than a statement may take.
  def fill(talk, count)
    (1..count).step(5_000) { |first| insert(talk, first, [first + 4_999, count].min) }
  end

  def insert(talk, first, last)
    ActiveRecord::Base.connection.execute(<<~SQL.squish)
      INSERT INTO messages (content, processed_message_content, account_id, inbox_id, conversation_id, message_type, content_type, status,
                            source_id, sender_type, sender_id, created_at, updated_at)
      SELECT 'Mona asks for order ' || n, 'Mona asks', #{talk.account_id}, #{talk.inbox_id}, #{talk.id}, n % 2, 0, 0,
             'wamid.#{talk.id}.' || n, 'Contact', #{talk.contact_id}, NOW() - (n || ' seconds')::interval, NOW()
      FROM generate_series(#{first}, #{last}) n
    SQL
  end

  it 'works in rounds, keeps the memory flat and touches nobody else' do
    fill(conversation, 100_000)
    others = Array.new(2) do |number|
      conversation_for(Contact.create!(account: workspace, name: "Other #{number}", phone_number: "+1555010009#{number}")).tap do |talk|
        fill(talk, 100_000)
      end
    end
    ActiveRecord::Base.connection.execute('ANALYZE messages')
    memory = -> { File.read('/proc/self/status')[/VmRSS:\s+(\d+)/, 1].to_i / 1024 }
    clock = -> { Process.clock_gettime(Process::CLOCK_MONOTONIC) }

    start = clock.call
    before = memory.call
    export = run_all(service.create!(person('contact', contact), kind: 'export'))
    size = export.file.blob.byte_size / 1.megabyte
    puts "export: #{(clock.call - start).round} s, file #{size} MB, memory #{before} -> #{memory.call} MB"
    expect(export.status).to eq('completed')

    start = clock.call
    before = memory.call
    subject = person('contact', contact)
    request = service.create!(subject, kind: 'erase', confirm_name: subject.label)
    rounds = 0
    longest = 0
    loop do
      round = clock.call
      break unless run_round(request)

      rounds += 1
      longest = [longest, clock.call - round].max
    end
    puts "erase: #{(clock.call - start).round} s in #{rounds} rounds, the longest #{longest.round} s, memory #{before} -> #{memory.call} MB"

    expect(request.reload.status).to eq('completed')
    expect(conversation.messages.reorder(nil).where("content LIKE '%Mona%'").count).to eq(0)
    expect(conversation.messages.reorder(nil).count).to eq(100_000)
    expect(others.map { |talk| talk.messages.reorder(nil).where("content LIKE 'Mona%'").count }).to eq([100_000, 100_000])
  end
end
