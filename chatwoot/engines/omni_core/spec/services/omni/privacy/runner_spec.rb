# frozen_string_literal: true

require_relative '../../../omni_privacy_helper'

# Rounds, services that are down, jobs that die, several at once: never "completed" while something is left.
RSpec.describe Omni::Privacy::Runner do
  include_context 'with privacy requests'

  let(:contact) { new_contact }
  let(:conversation) { conversation_for(contact, status: :resolved) }

  def order(record = contact, **)
    subject = person('contact', record)
    service.create!(subject, kind: 'erase', confirm_name: subject.label, **)
  end

  def run(request) = run_round(request)

  def identity_fails_once!
    failed = false
    allow_any_instance_of(Omni::Privacy::ContactIdentityStep).to receive(:call).and_wrap_original do |original|
      next original.call if failed

      failed = true
      raise 'the database was away'
    end
  end

  def down!(name)
    stub_request(:post, %r{#{name}\.test/.+/privacy/purge}).to_return(status: 503)
  end

  def up!(name)
    stub_request(:post, %r{#{name}\.test/.+/privacy/purge}).to_return(status: 200, body: { done: true }.to_json)
  end

  it 'waits while a service is down, does the rest, and finishes by itself when it is back' do
    say(conversation, 'I am Mona')
    down!('omni-ai')
    request = order

    next_at = run(request)

    expect(request.reload).to have_attributes(status: 'waiting', failures: { 'omni-ai' => 'unreachable' }, completed_at: nil)
    expect(next_at).to be_within(5.seconds).of(1.minute.from_now)
    expect(contact.reload.name).to start_with('Former customer')
    expect(request.progress['done']).to eq(Omni::Privacy::ContactEraser::STEPS - ['omni-ai'])

    up!('omni-ai')
    expect(run_all(request)).to have_attributes(status: 'completed', failures: {}, subject_encrypted: nil)
  end

  it 'says Failed with the service after the last try, and Try again does only what is left' do
    conversation
    down!('omni-flows')
    request = order
    described_class::PAUSES.size.times { run(request) }
    expect(request.reload.status).to eq('waiting')

    expect(run(request)).to be_nil
    expect(request.reload).to have_attributes(status: 'failed', failures: { 'omni-flows' => 'unreachable' })
    failed = Omni::AuditLog.where(action: 'privacy.failed').last
    expect(failed.metadata).to include('request_id' => request.id, 'services' => { 'omni-flows' => 'unreachable' })
    expect(run(request)).to be_nil

    up!('omni-flows')
    allow(Omni::Privacy::ConversationSteps).to receive(:new).and_call_original
    service.try_again!(request)
    run(request)
    expect(Omni::Privacy::ConversationSteps).not_to have_received(:new)
    expect(run_all(request).status).to eq('completed')
    expect { service.try_again!(request) }.to raise_error(Omni::Privacy::Refused, 'not_failed')
  end

  it 'goes no further while the first step is not done: only that step knows the names to take out' do
    text = say(conversation, 'I am Mona Demo and I like the blue shirt')
    identity_fails_once!
    request = order(keep_text: true)

    run(request)

    expect(request.reload).to have_attributes(status: 'waiting', failures: { 'omni-core' => 'error' })
    expect(request.progress['done'].to_a).to eq([])
    expect(text.reload.content).to include('Mona Demo')
    expect(run_all(request).status).to eq('completed')
    expect(text.reload.content).to eq("I am Former customer ##{contact.id} and I like the blue shirt")
  end

  it 'obeys a legal hold that was placed while the erase waited for its first step' do
    text = say(conversation, 'I am Mona Demo')
    identity_fails_once!
    request = order
    run(request)

    service.hold!(contact)

    expect(run_all(request)).to have_attributes(status: 'failed', failures: { 'omni-core' => 'legal_hold' })
    expect([contact.reload.name, text.reload.content]).to eq(['Mona Demo', 'I am Mona Demo'])
    expect(conversation.reload.additional_attributes).not_to have_key('erased_at')
  end

  it 'does not take the second look early, also when two jobs of one request wait in the queue' do
    request = order
    next_at = run(request)

    expect(described_class.new(request.id).call).to be_nil
    expect(request.reload).to have_attributes(status: 'running', completed_at: nil, progress: include('pass' => 2, 'done' => []))
    travel_to(next_at + 1.second) { expect(described_class.new(request.id).call).to be_nil }
    expect(request.reload.status).to eq('completed')
  end

  it 'deletes every export file of the person, also one made before a merge, and no other' do
    export = ->(one) { run_all(service.create!(person('contact', one), kind: 'export')) }
    other = Contact.create!(account: workspace, name: 'Omar Demo')
    old = Contact.create!(account: workspace, name: 'Mona Old')
    mine, before_merge, not_mine = [contact, old, other].map(&export)
    blobs = [mine, before_merge, not_mine].map { |request| request.file.blob }
    Omni::ContactMerger.new(account: workspace, user: admin).merge!(keep_id: contact.id, other_id: old.id)

    expect(run_all(order).status).to eq('completed')

    expect(blobs.map { |blob| on_disk?(blob) }).to eq([false, false, true])
    expect([mine, before_merge, not_mine].map { |request| request.reload.file_ready? }).to eq([false, false, true])
    expect(Omni::AuditLog.where(action: 'privacy.file_deleted').count).to eq(2)
  end

  it 'goes on with the next ticket after a pause, not with the first one again' do
    stub_const('Omni::Privacy::RecordSteps::PART', 1)
    3.times { |number| Omni::Ticket.create!(account: workspace, contact: contact, subject: "Mona #{number}", status: 'open') }
    seen = []
    allow_any_instance_of(Omni::Privacy::RecordSteps).to receive(:empty_ticket).and_wrap_original do |original, ticket|
      seen << ticket.id
      original.call(ticket)
      travel(described_class::ROUND + 1.second)
    end

    expect(run_all(order).status).to eq('completed')

    expect(seen.tally.values).to eq([2, 2, 2])
  end

  it 'names the file storage when a file cannot be deleted, and keeps the row that names the file' do
    attachment = say(conversation, 'see').attachments.create!(account_id: workspace.id, file_type: :file)
    blob = file!(attachment, :file)
    allow_any_instance_of(ActiveStorage::Service::DiskService).to receive(:delete).and_raise(Errno::EACCES)
    request = order

    run(request)

    expect(request.reload.failures).to eq('storage' => 'unreachable')
    expect(attachment.reload.file.blob).to eq(blob)
    allow_any_instance_of(ActiveStorage::Service::DiskService).to receive(:delete).and_call_original
    expect(run_all(request).status).to eq('completed')
    expect(on_disk?(blob)).to be(false)
  end

  it 'goes on where a worker stopped that was shut down in the middle' do
    texts = Array.new(3) { |number| say(conversation, "Mona #{number}") }
    stub_const('Omni::Privacy::ConversationSteps::PART', 1)
    parts = 0
    allow_any_instance_of(Omni::Privacy::ConversationSteps).to receive(:empty_part).and_wrap_original do |original, ids|
      raise Interrupt if (parts += 1) == 2

      original.call(ids)
    end
    request = order

    expect { run(request) }.to raise_error(Interrupt)
    expect(texts.map { |text| text.reload.content.include?('Mona') }).to eq([false, true, true])
    expect(request.reload).to have_attributes(status: 'running', lease_token: nil)

    expect(run_all(request).status).to eq('completed')
    expect(texts.map { |text| text.reload.content }.uniq).to eq(['This message was deleted'])
  end

  it 'is taken over from a worker that died without a word, and not before its lease is over' do
    request = order
    request.update!(status: 'running', lease_token: 'dead', lease_until: 4.minutes.from_now, next_attempt_at: Time.current)

    expect(run(request)).to be_nil
    expect(contact.reload.name).to eq('Mona Demo')
    sweep = -> { Omni::PrivacySweepJob.perform_now }
    expect(&sweep).not_to have_enqueued_job(Omni::PrivacyRequestJob)

    travel_to(5.minutes.from_now) do
      expect(&sweep).to have_enqueued_job(Omni::PrivacyRequestJob).with(request.id)
      expect(run_all(request).status).to eq('completed')
    end
  end

  it 'stops at once when another worker took the request over' do
    3.times { |number| say(conversation, "Mona #{number}") }
    stub_const('Omni::Privacy::ConversationSteps::PART', 1)
    request = order
    allow_any_instance_of(Omni::Privacy::ConversationSteps).to receive(:empty_part).and_wrap_original do |original, ids|
      original.call(ids)
      request.class.where(id: request.id).update_all(lease_token: 'somebody else')
    end

    expect(run(request)).to be_nil
    expect(conversation.messages.where("content LIKE 'Mona%'").count).to eq(2)
    expect(request.reload).to have_attributes(status: 'running', lease_token: 'somebody else')
  end

  it 'works in short rounds: a very large contact never holds a worker, and is not completed too early' do
    stub_const('Omni::Privacy::ConversationSteps::PART', 2)
    7.times { |number| say(conversation, "Mona #{number}") }
    request = order
    # Every part of the messages takes longer than one round.
    allow_any_instance_of(Omni::Privacy::ConversationSteps).to receive(:empty_part).and_wrap_original do |original, ids|
      original.call(ids)
      travel(described_class::ROUND + 1.second)
    end
    rounds = 0

    while run(request) && rounds < 20
      rounds += 1
      left = conversation.messages.where("content LIKE 'Mona%'").count
      expect(request.reload).to have_attributes(status: 'running', lease_token: nil) if left.positive?
    end

    expect(rounds).to be_between(4, 8)
    expect(request.reload.status).to eq('completed')
    expect(conversation.messages.where("content LIKE 'Mona%'")).to be_empty
  end

  it 'looks a second time, five minutes later, for what a running job still saved' do
    request = order
    old_copy = Contact.find(contact.id)
    conversation
    next_at = run(request)
    expect(next_at).to be_within(5.seconds).of(5.minutes.from_now)
    expect(request.reload).to have_attributes(status: 'running', completed_at: nil)

    say(Conversation.find(conversation.id).tap { |row| row.additional_attributes = {} }, 'late words of Mona')
    old_copy.update!(name: 'Mona Again', phone_number: '+15550100044')
    expect(contact.reload).to have_attributes(name: "Former customer ##{contact.id}", phone_number: nil)

    expect(run_all(request).status).to eq('completed')
    expect(places_with('mona', '5550100044')).to be_empty
  end

  it 'empties again what was written on an emptied message or conversation between the two looks' do
    sent = say(conversation, 'an answer', message_type: :outgoing, sender: admin)
    voice = say(conversation, nil)
    copy = Conversation.find(conversation.id)
    request = order
    run(request)
    expect(sent.reload.content).to eq('This message was deleted')

    # The sender got its answer late, a transcript was written, a file fetched, a value saved.
    sent.update!(source_id: 'wamid.LATE')
    voice.update!(content: 'words of Mona', content_attributes: { 'omni_transcript' => { 'text' => 'words of Mona' } })
    blob = file!(sent.attachments.create!(account_id: workspace.id, file_type: :file), :file)
    copy.update!(custom_attributes: { 'note' => 'Mona likes tea' })

    expect(run_all(request).status).to eq('completed')
    expect(places_with('mona', 'wamid.LATE')).to be_empty
    expect([Attachment.count, on_disk?(blob)]).to eq([0, false])
  end

  it 'lets two run side by side in the whole installation and no more' do
    orders = Array.new(3) do |number|
      order(Contact.create!(account: workspace, name: "Person #{number}", phone_number: "+1555010007#{number}"))
    end
    orders.first(2).each { |row| row.update_columns(status: 'running', lease_token: 'x', lease_until: 5.minutes.from_now) }

    expect(run(orders.last)).to be_nil
    expect(orders.last.reload).to have_attributes(status: 'pending', lease_token: nil)
    orders.first.update_columns(lease_until: 1.minute.ago)
    expect(run(orders.last)).to be_present
  end

  it 'erases several people at the same time, each only their own data' do
    people = Array.new(3) do |number|
      Contact.create!(account: workspace, name: "Person #{number} Demo", phone_number: "+1555010008#{number}")
    end
    talks = people.map { |one| conversation_for(one, status: :resolved).tap { |row| say(row, "words of #{one.name}") } }
    first, second = people.first(2).map { |one| order(one) }

    20.times { [first, second].each { |request| run(request) if request.reload.status == 'running' || request.status == 'pending' } }

    expect([first, second].map { |request| request.reload.status }.uniq).to eq(['completed'])
    expect(talks.map { |row| row.messages.reorder(:id).last.content })
      .to eq(['This message was deleted', 'This message was deleted', 'words of Person 2 Demo'])
    expect(people.last.reload.name).to eq('Person 2 Demo')
  end

  it 'does not touch a completed request again' do
    request = run_all(order)
    before = request.attributes

    expect(run(request)).to be_nil
    expect(request.reload.attributes).to eq(before)
  end
end
