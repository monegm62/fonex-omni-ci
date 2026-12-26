# frozen_string_literal: true

require_relative '../../../omni_privacy_helper'

# The file a person gets: everything of theirs, nothing of others, unreadable at rest, gone after seven days.
RSpec.describe Omni::Privacy::Export do
  include_context 'with privacy requests'

  let(:contact) { new_contact(custom_attributes: { 'birthday' => '1 May' }) }
  let(:conversation) { conversation_for(contact, status: :resolved) }

  def export!(type, record)
    run_all(service.create!(person(type, record), kind: 'export'))
  end

  # A reader of its own, by the central directory, so that the writer is not checked by itself.
  def unzip(bytes)
    count, _size, position = bytes[bytes.rindex("PK\x05\x06".b)..].unpack('x10vVV')
    Array.new(count) do
      crc, packed, size, name_size, offset = bytes[position..].unpack('x16VVVvx12V')
      name = bytes[position + 46, name_size]
      start = offset + 30 + bytes[offset + 26, 2].unpack1('v')
      data = Zlib::Inflate.new(-Zlib::MAX_WBITS).inflate(bytes[start, packed])
      expect([data.bytesize, Zlib.crc32(data)]).to eq([size, crc])
      position += 46 + name_size
      [name.force_encoding('UTF-8'), data.force_encoding('UTF-8')]
    end.to_h
  end

  def open_file(request)
    body = Omni::Privacy::DownloadBody.new(request)
    bytes = +''.b
    body.each { |chunk| bytes << chunk }
    body.close
    unzip(bytes)
  end

  def list(files, name)
    JSON.parse(files.fetch("#{name}.json"))
  end

  it 'holds the contact, the talks, tickets, answers and campaigns, as JSON and as CSV' do
    say(conversation, 'مرحبا، أنا منى')
    file!(say(conversation, '=1+1').attachments.create!(account_id: workspace.id, file_type: :file), :file)
    say(conversation, 'with pleasure', message_type: :outgoing, sender: admin)
    contact.notes.create!(account: workspace, user: admin, content: 'likes tea')
    Omni::Ticket.create!(account: workspace, contact: contact, subject: 'No bill', status: 'open')
    survey = say(conversation, 'Rate', message_type: :template, content_type: :input_csat, sender: nil)
    CsatSurveyResponse.create!(account: workspace, conversation: conversation, contact: contact, message: survey, rating: 4,
                               feedback_message: 'fine')
    Omni::CampaignOptOut.create!(account: workspace, phone_hmac: Omni::PhoneHmac.for_phone(phone), source: 'keyword')

    request = export!('contact', contact)

    expect(request).to have_attributes(status: 'completed', expires_at: be_within(1.minute).of(7.days.from_now))
    files = open_file(request)
    expect(list(files, 'contact').sole).to include('name' => 'Mona Demo', 'phone_number' => phone,
                                                   'custom_attributes' => { 'birthday' => '1 May' })
    expect(list(files, 'messages').map { |row| row.values_at('from', 'text') })
      .to eq([['customer', 'مرحبا، أنا منى'], ['customer', '=1+1'], ['company', 'with pleasure'], %w[automatic Rate]])
    expect(list(files, 'tickets').sole).to include('subject' => 'No bill')
    expect(list(files, 'survey_answers').sole).to include('rating' => 4, 'feedback_message' => 'fine')
    expect(list(files, 'notes').sole['content']).to eq('likes tea')
    expect(list(files, 'files').sole['name']).to eq('file.txt')
    expect(list(files, 'marketing_choices').sole['kind']).to eq('refusal')
    csv = CSV.parse(files['messages.csv'].delete_prefix("\uFEFF"), headers: true)
    # A cell that a spreadsheet would run as a formula is made harmless.
    expect(csv.pluck('text')).to eq(['مرحبا، أنا منى', "'=1+1", 'with pleasure', 'Rate'])
    expect(JSON.parse(files['about.json'])).to include('company' => 'Acme Invite Demo',
                                                       'person' => { 'type' => 'contact', 'id' => contact.id })
    # A colleague is not named: that is another person's data.
    expect(files.values.join).not_to include('Admin Demo')
  end

  it 'holds what the two services keep, and no word of another contact or another company' do
    say(conversation, 'my words')
    say(conversation_for(Contact.create!(account: workspace, name: 'Omar Demo', phone_number: '+15550100060')), 'words of Omar')
    elsewhere = create(:channel_whatsapp, account: Account.create!(name: 'Second Demo'), phone_number: '+15550100002',
                                          sync_templates: false, validate_provider_config: false)
    say(conversation_for(new_contact(account: elsewhere.account), channel: elsewhere), 'words to another company')
    pages = [{ items: [{ kind: 'ai_run', conversation_id: conversation.id, at: 't', data: { question: 'q1' } }], next: 'ai_run:1' },
             { items: [{ kind: 'sentiment', conversation_id: conversation.id, at: 't', data: { sentiment: 'negative' } }], next: nil }]
    stub_request(:post, %r{omni-ai\.test/v1/runtime/privacy/export}).to_return(*pages.map { |page| { status: 200, body: page.to_json } })

    files = open_file(export!('contact', contact))

    expect(list(files, 'ai').pluck('kind')).to eq(%w[ai_run sentiment])
    expect(files.values.join).to include('my words')
    expect(files.values.join).not_to match(/Omar|another company/)
    asked = a_request(:post, %r{privacy/export}).with { |sent| JSON.parse(sent.body)['conversation_ids'] == [conversation.id] }
    expect(asked).to have_been_made.times(3)
  end

  it 'gives the real values, whatever the masking switch says' do
    Omni::WorkspaceSetting.find_or_initialize_by(account_id: workspace.id).update!(mask_personal_data_enabled: true)

    files = open_file(export!('contact', contact))

    expect(list(files, 'contact').sole).to include('phone_number' => phone, 'email' => email)
  end

  it 'cannot be read at rest, nor opened after a change, nor after its key is gone' do
    say(conversation, 'my secret words')
    request = export!('contact', contact)
    stored = request.file.download

    expect(stored).not_to include("PK\x03\x04".b)
    expect(stored).not_to include('secret')
    expect(request.file_key_encrypted).to start_with('v1:')
    blob = request.file.blob
    path = blob.service.send(:path_for, blob.key)
    File.binwrite(path, stored.dup.tap { |bytes| bytes.setbyte(40, bytes.getbyte(40) ^ 1) })
    blob.update_columns(checksum: Digest::MD5.file(path).base64digest)
    expect { open_file(request) }.to raise_error(Omni::SecretBox::DecryptionError)
  end

  it 'is deleted after seven days, with its key, and that is on record' do
    request = export!('contact', contact)
    blob = request.file.blob
    travel_to(6.days.from_now) { Omni::PrivacySweepJob.perform_now }
    expect(on_disk?(blob)).to be(true)

    travel_to(8.days.from_now) do
      expect(request.reload).not_to be_file_ready
      Omni::PrivacySweepJob.perform_now
    end

    expect(on_disk?(blob)).to be(false)
    expect(request.reload).to have_attributes(status: 'completed', file_key_encrypted: nil)
    expect(request.file).not_to be_attached
    expect(Omni::AuditLog.where(action: 'privacy.file_deleted').count).to eq(1)
  end

  it 'removes the working folder of an export whose worker was killed' do
    left, working = Array.new(2) { Dir.mktmpdir(described_class::FOLDER) }
    File.utime(2.days.ago.to_time, 2.days.ago.to_time, left)

    Omni::PrivacySweepJob.perform_now

    expect([left, working].map { |folder| Dir.exist?(folder) }).to eq([false, true])
  ensure
    FileUtils.remove_entry(working, true)
  end

  it 'waits while a service is down: a file with a part missing is never given out' do
    stub_request(:post, %r{omni-ai\.test/v1/runtime/privacy/export}).to_return(status: 503)

    conversation

    request = export!('contact', contact)

    expect(request).to have_attributes(status: 'waiting', failures: { 'omni-ai' => 'unreachable' })
    expect(request.file).not_to be_attached
  end

  it 'leaves one file when a run died after it had stored one' do
    request = service.create!(person('contact', contact), kind: 'export')
    2.times { described_class.new(request.reload, pace: instance_double(Omni::Privacy::Pace, tick: nil)).call }

    expect(ActiveStorage::Attachment.where(record_type: 'Omni::PrivacyRequest').count).to eq(1)
    expect(open_file(request.reload)).to include('contact.json')
  end

  it 'holds of a staff user only what this company has, and no other person of it' do
    user = member!('sara.agent@example.test', 'agent', name: 'Sara Agent').user
    there = Account.create!(name: 'Second Demo')
    member!('sara.agent@example.test', 'admin', account: there)
    say(conversation, 'I will help you', message_type: :outgoing, sender: user)
    say(conversation, 'I am the Admin', message_type: :outgoing, sender: admin)
    channel = create(:channel_whatsapp, account: there, phone_number: '+15550100002', sync_templates: false,
                                        validate_provider_config: false)
    talk = conversation_for(new_contact(account: there), channel: channel)
    say(talk, 'secret of the other company', message_type: :outgoing, sender: user)
    Omni::Ticket.create!(account: workspace, subject: 'Mine', status: 'open', assignee: user)
    membership = Omni::WorkspaceMembership.find_by!(account: workspace, user: user)
    Omni::MemberActions.new(account: workspace, actor: admin).change_role!(membership, 'supervisor')

    files = open_file(export!('user', user))

    expect(list(files, 'profile').sole).to include('name' => 'Sara Agent', 'email' => 'sara.agent@example.test')
    expect(list(files, 'messages').pluck('text')).to eq(['I will help you'])
    expect(list(files, 'membership').sole).to include('role' => 'supervisor', 'company' => 'Acme Invite Demo')
    expect(list(files, 'role_history').sole['details']).to include('old_role' => 'agent', 'new_role' => 'supervisor')
    expect(list(files, 'tickets').sole['subject']).to eq('Mine')
    expect(files.values.join).not_to match(/other company|Second Demo|I am the Admin/)
  end

  it 'reads the messages of a large conversation in order, page by page, also those of one second' do
    stub_const('Omni::Privacy::Walk::PART', 3)
    same = 1.day.ago.change(usec: 0)
    texts = Array.new(10) { |number| say(conversation, "no #{number}", created_at: same + (number / 4).seconds).content }

    expect(list(open_file(export!('contact', contact)), 'messages').pluck('text')).to eq(texts)
  end
end
