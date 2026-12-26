# frozen_string_literal: true

require_relative '../../../omni_privacy_helper'

# Erase of one contact: what goes, what stays, and above all whose data is not touched.
RSpec.describe Omni::Privacy::ContactEraser do
  include_context 'with privacy requests'

  let!(:contact) do
    new_contact(identifier: 'crm-77-mona', location: 'Nile Street', custom_attributes: { 'birthday' => '1 May' },
                additional_attributes: { 'gender' => 'female', 'unverified_phone' => '+15550100099' })
  end
  let!(:conversation) do
    conversation_for(contact, status: :resolved, custom_attributes: { 'campaign_id' => 'summer', 'note' => 'likes tea' })
  end

  # Everything the company can hold about the person.
  def fill_everything
    say(conversation, 'I am Mona Demo, write to mona.demo@example.test', source_id: 'wamid.MONA1')
    voice = say(conversation, nil, source_id: 'wamid.MONA2')
    note = voice.attachments.create!(account_id: workspace.id, file_type: :audio, meta: { 'transcribed_text' => 'Mona speaking' })
    @files = [file!(note, :file)]
    say(conversation, 'Dear Mona, your order is ready', message_type: :outgoing, sender: admin)
    say(conversation, 'Mona sounded angry', message_type: :outgoing, sender: admin, private: true)
    fill_records
    fill_merge
  end

  def fill_records
    contact.notes.create!(account: workspace, user: admin, content: 'Mona is a VIP')
    contact.update_labels(%w[vip])
    contact.avatar.attach(io: Rails.root.join('spec/assets/avatar.png').open, filename: 'mona.png', content_type: 'image/png')
    @files << contact.avatar.blob
    @ticket = Omni::Ticket.create!(account: workspace, contact: contact, conversation: conversation, subject: 'Mona has no bill',
                                   status: 'open', description_html: '<p>Call Mona</p>',
                                   custom_attributes: { 'category' => 'billing', 'iban' => 'Mona 123' })
    ticket_file = Omni::TicketAttachment.new(account: workspace, ticket: @ticket)
    ticket_file.file.attach(io: StringIO.new('bill of Mona'), filename: 'mona-bill.txt', content_type: 'text/plain')
    ticket_file.save!
    @files << ticket_file.file.blob
    fill_results
  end

  def fill_results
    survey = say(conversation, 'Rate your conversation', message_type: :template, content_type: :input_csat, sender: nil)
    CsatSurveyResponse.create!(account: workspace, conversation: conversation, contact: contact, message: survey, rating: 1,
                               feedback_message: 'Mona is not happy')
    of_conversation = { account: workspace, conversation: conversation }
    Omni::ConversationInsight.create!(**of_conversation, classification: 'abandoned_order', root_cause: 'other',
                                                         evidence: 'Mona said it is too late', extracted_at: Time.current)
    Omni::ConversationEvent.record!(**of_conversation, event_type: 'transferred_agent', summary: 'A transferred to B',
                                                       metadata: { 'note' => 'Mona wants a man', 'to_user_id' => admin.id })
    Omni::SalesOrder.create!(**of_conversation, contact: contact, external_order_id: 'o-1', source_platform: 'api', status: 'paid',
                                                currency: 'EGP', amount_cents: 5000, ordered_at: Time.current,
                                                metadata: { 'buyer' => 'Mona' })
    Omni::AdReferral.create!(account_id: workspace.id, conversation_id: conversation.id, platform: 'whatsapp', source_type: 'ad',
                             source_id: 'ad-1', headline: 'Summer', click_id: 'click-of-mona', received_at: Time.current)
  end

  def fill_merge
    other = Contact.create!(account: workspace, name: 'Mona Old', email: 'mona.old@example.test')
    Omni::ContactMerge.create!(account_id: workspace.id, removed_contact_id: 999_001, surviving_contact_id: contact.id, user_id: admin.id,
                               snapshot: { 'contact' => other.attributes.merge('phone_number' => '+15550100043'),
                                           'survivor_before' => contact.attributes })
    other.delete
  end

  it 'leaves nothing of the person in any table or in the file storage' do
    fill_everything
    expect(places_with('mona')).not_to be_empty

    perform_enqueued_jobs(only: ActiveStorage::PurgeJob) { expect(erase!('contact', contact).status).to eq('completed') }

    words = %w[mona 5550100042 5550100043 5550100099 crm-77 click-of birthday female] + ['Nile Street', 'likes tea']
    expect(places_with(*words)).to be_empty
    expect(@files.map { |blob| on_disk?(blob) }).to eq([false, false, false])
    expect(ActiveStorage::Blob.where(id: @files.map(&:id))).to be_empty
    expect(contact.reload).to have_attributes(name: "Former customer ##{contact.id}", phone_number: nil, email: nil, identifier: nil)
  end

  it 'keeps the rows the reports count, with their ids, dates and states' do
    fill_everything
    rows = lambda do
      { messages: conversation.messages.reorder(:id).pluck(:id, :message_type, :created_at, :private, :content_type),
        rating: CsatSurveyResponse.pluck(:id, :rating), order: Omni::SalesOrder.pluck(:id, :amount_cents, :status),
        ticket: Omni::Ticket.pluck(:id, :status, :ticket_number),
        events: Omni::ConversationEvent.order(:id).pluck(:id, :event_type, :occurred_at) }
    end
    before = rows.call

    erase!('contact', contact)

    expect(rows.call).to eq(before)
    expect(conversation.reload).to have_attributes(contact_id: contact.id, custom_attributes: { 'campaign_id' => 'summer' })
    expect(@ticket.reload.custom_attributes).to eq('category' => 'billing')
    expect(conversation.messages.reorder(:id).first.content).to eq('This message was deleted')
  end

  it 'keeps the text without the person when the Admin chose that' do
    say(conversation, 'I am Mona Demo, call +15550100042 or mona.demo@example.test about the blue shirt')
    file = file!(say(conversation, 'see the picture').attachments.create!(account_id: workspace.id, file_type: :file), :file)

    erase!('contact', contact, keep_text: true)

    name = "Former customer ##{contact.id}"
    expect(conversation.messages.reorder(:id).pluck(:content))
      .to eq(["I am #{name}, call [number] or [email] about the blue shirt", 'see the picture'])
    expect(on_disk?(file)).to be(false)
    expect(places_with('mona', '5550100042')).to be_empty
  end

  it 'leaves the same number in another company, and every other contact of this one, as they are' do
    other_company = Account.create!(name: 'Second Demo')
    other_channel = create(:channel_whatsapp, account: other_company, provider: 'whatsapp_cloud', phone_number: '+15550100002',
                                              sync_templates: false, validate_provider_config: false)
    same_person = new_contact(account: other_company)
    there = conversation_for(same_person, channel: other_channel)
    say(there, 'Mona Demo writes here too', source_id: 'wamid.THERE')
    colleague = Contact.create!(account: workspace, name: 'Mona Demo', phone_number: '+15550100050', email: 'mona.second@example.test')
    her = conversation_for(colleague)
    say(her, 'another Mona Demo', source_id: 'wamid.HER')
    picture = file!(her.messages.first.attachments.create!(account_id: workspace.id, file_type: :file), :file)
    note = colleague.notes.create!(account: workspace, user: admin, content: 'the other Mona')
    snapshot = -> { [same_person, colleague, there, her, *there.messages, *her.messages, note].map { |row| row.reload.attributes } }
    before = snapshot.call

    erase!('contact', contact)

    expect(snapshot.call).to eq(before)
    expect(on_disk?(picture)).to be(true)
    expect([same_person, colleague].map { |row| row.contact_inboxes.pluck(:source_id) }).to eq([['15550100042'], ['15550100050']])
    expect(@purged.values.flatten.flat_map { |body| body['conversation_ids'] }.uniq).to eq([conversation.id])
    expect(@purged.values.flatten.flat_map { |body| body['message_ids'].to_a }).not_to include(*there.messages.ids, *her.messages.ids)
  end

  it 'does not delete a file that another record also uses' do
    blob = file!(say(conversation, 'a').attachments.create!(account_id: workspace.id, file_type: :file), :file)
    other = conversation_for(Contact.create!(account: workspace, name: 'Omar Demo', phone_number: '+15550100051'))
    copy = say(other, 'b').attachments.new(account_id: workspace.id, file_type: :file)
    copy.file.attach(blob)
    copy.save!

    erase!('contact', contact)

    expect(on_disk?(blob)).to be(true)
    expect(copy.reload.file).to be_attached
  end

  it 'closes an open conversation, takes no new message in it, and frees the queue' do
    open = conversation_for(contact, status: :open, assignee: admin)
    say(open, 'hello')

    erase!('contact', contact)

    expect(open.reload).to be_resolved
    expect { say(open, 'Dear Mona', message_type: :outgoing, sender: admin) }.to raise_error(ActiveRecord::RecordInvalid, /erased/)
    expect { open.open! }.to raise_error(ActiveRecord::RecordInvalid, /erased/)
    expect(open.reload).to be_resolved
  end

  it 'leaves a received e-mail that another company also got' do
    there = Account.create!(name: 'Second Demo')
    channel = create(:channel_whatsapp, account: there, phone_number: '+15550100002', sync_templates: false,
                                        validate_provider_config: false)
    say(conversation, 'hello both', source_id: 'both@example.test')
    say(conversation_for(new_contact(account: there), channel: channel), 'hello both', source_id: 'both@example.test')
    say(conversation, 'hello you', source_id: 'only@example.test')
    both, only = %w[both only].map do |name|
      raw = "From: mona.demo@example.test\r\nMessage-ID: <#{name}@example.test>\r\n\r\nhello"
      ActionMailbox::InboundEmail.create_and_extract_message_id!(raw)
    end

    erase!('contact', contact)

    expect(ActionMailbox::InboundEmail.where(id: [both.id, only.id]).ids).to eq([both.id])
  end

  it 'counts a number that a merge gave to another contact as shared' do
    other = Contact.create!(account: workspace, name: 'Omar Demo', email: 'omar@example.test')
    Omni::ContactMerge.create!(account_id: workspace.id, removed_contact_id: 999_002, surviving_contact_id: other.id, user_id: admin.id,
                               snapshot: { 'contact' => { 'phone_number' => phone, 'email' => email.upcase } })

    identity = Omni::Privacy::ContactIdentity.new(contact)

    expect(identity.others_with_same_address).to eq([other.id])
    expect(identity.to_h).to include('phones' => [], 'emails' => [], 'shared' => true)
  end

  it 'never writes to the audit log rows that are there, and hides the name in them on the screen' do
    old = Omni::AuditLog.record!(action: 'contact.updated', actor_user_id: admin.id, account_id: workspace.id, target_type: 'Contact',
                                 target_id: contact.id, metadata: { name: 'Mona Demo', email: email })
    mail = Omni::AuditLog.record!(action: 'inbox.outbound_email_started', actor_user_id: admin.id, account_id: workspace.id,
                                  target_type: 'Conversation', target_id: conversation.id, metadata: { to_email: email, channel_id: 1 })
    template = Omni::AuditLog.record!(action: 'inbox.outbound_template_started', actor_user_id: admin.id, account_id: workspace.id,
                                      target_type: 'Conversation', target_id: conversation.id, metadata: { phone_number: phone })
    count = Omni::AuditLog.count

    erase!('contact', contact)

    expect(old.reload.metadata).to eq('name' => 'Mona Demo', 'email' => email)
    rows = Omni::AuditLogQueryService.new(account: workspace, params: {}).paginate[:audit_logs]
    expect(rows.to_json).not_to match(/mona|5550100042/i)
    expect(mail.reload.metadata['to_email']).to eq(email)
    added = Omni::AuditLog.where('id > ?', template.id).order(:id).pluck(:action)
    expect(added).to include('privacy.erase_requested', 'privacy.erase_completed')
    expect(Omni::AuditLog.count).to eq(count + added.size)
    expect(Omni::AuditLog.where("action LIKE 'privacy.%'").to_json).not_to match(/mona|5550100042/i)
  end

  describe 'what is kept by number' do
    let(:config) do
      Omni::ChannelConfig.create!(account: workspace, inbox: whatsapp.inbox, channel_kind: 'whatsapp_cloud', tag: 'wa_pr',
                                  brand_label: 'WA')
    end
    let(:hash) { Omni::PhoneHmac.for_phone(phone) }
    let(:campaign) do
      Omni::Campaign.create!(account: workspace, channel_config: config, inbox: config.inbox, name: 'Promo', status: 'running',
                             template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
                             idempotency_key: SecureRandom.uuid)
    end

    def recipient(number, status, **attrs)
      Omni::CampaignRecipient.create!(campaign: campaign, account: workspace, phone_e164: number, status: status, wamid: "wamid.#{number}",
                                      phone_hmac: Omni::PhoneHmac.for_phone(number), variables: ["for #{number}"], **attrs)
    end

    it 'empties campaign rows, stops what waits and keeps the counts' do
      sent = recipient(phone, 'read', replied_at: Time.current)
      other = recipient('+15550100060', 'pending')
      counters = Omni::CampaignCountersService.for_campaign(campaign)

      erase!('contact', contact)

      expect(Omni::CampaignCountersService.for_campaign(campaign)).to eq(counters)
      expect(sent.reload).to have_attributes(phone_e164: nil, phone_hmac: "erased:#{sent.id}", wamid: nil, variables: {}, status: 'read')
      expect(other.reload).to have_attributes(phone_e164: '+15550100060', status: 'pending', variables: ['for +15550100060'])

      waiting = recipient('+15550100061', 'pending')
      erase!('contact', Contact.create!(account: workspace, name: 'Hani Demo', phone_number: '+15550100061'))
      expect(waiting.reload).to have_attributes(status: 'cancelled', phone_e164: nil)
    end

    it 'waits for a message that is leaving at this moment, and is not completed before' do
      leaving = recipient(phone, 'sending', claimed_at: Time.current)

      request = erase!('contact', contact)

      expect(request).to have_attributes(status: 'waiting', failures: { 'omni-core' => 'message_being_sent' })
      expect(leaving.reload.phone_e164).to eq(phone)
      leaving.update!(status: 'sent')
      expect(run_all(request).status).to eq('completed')
      expect(leaving.reload.phone_e164).to be_nil
    end

    it 'removes the person from an uploaded list and leaves the others in it' do
      upload = Omni::CampaignAudienceUpload.new(account: workspace, channel_config: config, file_name: 'list.csv', row_count: 2,
                                                valid_count: 2, expires_at: 1.day.from_now)
      upload.rows = [[phone, hash, ['Mona']], ['+15550100060', Omni::PhoneHmac.for_phone('+15550100060'), ['Omar']]]
      upload.first_row_preview = { 'phone_masked' => '+15', 'values' => ['Mona'] }
      upload.save!

      erase!('contact', contact)

      expect(upload.reload.rows.map { |row| [row.first, row.last] }).to eq([['+15550100060', ['Omar']]])
      expect(upload).to have_attributes(valid_count: 1)
      expect(upload.first_row_preview['values']).to eq(['Omar'])
    end

    it 'keeps a refusal of marketing, and withdraws a consent' do
      Omni::CampaignOptOut.create!(account: workspace, phone_hmac: hash, source: 'keyword')
      consent = Omni::MarketingConsent.create!(account: workspace, phone_hmac: hash, category: 'MARKETING', source: 'form',
                                               given_at: 1.day.ago, evidence_ref: 'form of Mona')

      erase!('contact', contact)

      expect(Omni::CampaignOptOut.where(phone_hmac: hash)).to exist
      expect(consent.reload).to have_attributes(evidence_ref: nil, withdrawn_at: be_present)
    end

    it 'forgets the marketing templates sent to the person, and nobody else' do
      theirs, *others = [[workspace, hash], [workspace, 'another-hash'], [Account.create!(name: 'Other'), hash]].map.with_index do |row, id|
        Omni::MarketingSend.create!(account: row.first, phone_hmac: row.last, message_id: id)
      end

      erase!('contact', contact)

      expect(Omni::MarketingSend.where(id: theirs)).to be_empty
      expect(Omni::MarketingSend.where(id: others).count).to eq(2)
    end

    it 'leaves what is kept by a number that another contact of the company also has' do
      relative = Contact.create!(account: workspace, name: 'Same Phone Demo')
      second = create(:channel_whatsapp, account: workspace, phone_number: '+15550100003', sync_templates: false,
                                         validate_provider_config: false)
      ContactInbox.create!(contact: relative, inbox: second.inbox, source_id: phone.delete('+'))
      row = recipient(phone, 'pending')

      erase!('contact', contact)

      expect(row.reload).to have_attributes(status: 'pending', phone_e164: phone)
    end
  end

  it 'drops waiting webhooks about the person and leaves the others' do
    Omni::WorkspaceSetting.find_or_initialize_by(account_id: workspace.id).update!(public_api_enabled: true)
    endpoint = Omni::WebhookEndpoint.new(account: workspace, url: 'https://hooks.example.test/x', events: Omni::WebhookEndpoint::EVENTS)
    endpoint.new_secret
    endpoint.save!
    Omni::WebhookDelivery.delete_all
    say(conversation, 'a word of Mona')
    contact.update!(name: 'Mona Demo Two')
    say(conversation_for(Contact.create!(account: workspace, name: 'Omar Demo', phone_number: '+15550100051')), 'a word of Omar')
    waiting = -> { Omni::WebhookDelivery.pending.map { |row| JSON.parse(row.body)['data'].to_json } }
    expect(waiting.call.grep(/Mona/).size).to be >= 2

    erase!('contact', contact)

    expect(waiting.call.grep(/Mona/)).to be_empty
    expect(waiting.call.grep(/Omar/)).not_to be_empty
  end

  it 'removes the uploaded list that brought the person in, and what a call left' do
    import = create(:data_import, account: workspace, source_provider: 'csv', source_type: 'file', import_types: ['contacts'],
                                  status: :completed)
    item = import.items.create!(source_provider: 'csv', source_object_type: 'contact', source_object_id: 'row:1', status: :imported,
                                metadata: { fields: { email: email } }, chatwoot_record_type: 'Contact', chatwoot_record_id: contact.id)
    other = create(:data_import, account: workspace, source_provider: 'csv', source_type: 'file', import_types: ['contacts'],
                                 status: :completed)
    call = Omni::ContactMerger::Call.create!(account_id: workspace.id, inbox_id: conversation.inbox_id, conversation_id: conversation.id,
                                             contact_id: contact.id, provider_call_id: 'CA-1', direction: 0, status: 'completed',
                                             duration_seconds: 61, transcript: 'Mona speaks', meta: { 'from' => phone })

    perform_enqueued_jobs(only: [Internal::ExpireDataOperationFilesJob, ActiveStorage::PurgeJob]) { erase!('contact', contact) }

    expect(import.reload.import_file).not_to be_attached
    expect(item.reload.metadata).to eq({})
    expect(other.reload.import_file).to be_attached
    expect(call.reload).to have_attributes(transcript: nil, meta: {}, duration_seconds: 61, provider_call_id: start_with('erased:'))
  end

  it 'takes its merged identities with it: an old number leads to nobody' do
    fill_everything

    erase!('contact', contact)

    expect(Omni::ContactMerge.survivor_for_identity(workspace.id, phones: ['+15550100043'])).to be_nil
    expect(Omni::ContactMerge.resolve(workspace.id, 999_001)).to eq(999_001)
  end

  it 'erases public comments and does not take them in again' do
    config = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'facebook_comments', attrs: { name: 'Page', tag: 'page_pr', page_id: 'page-pr', page_access_token: 'tok', app_secret: 'sec' }
    )
    event = { platform: 'facebook', post_id: 'post-1', external_comment_id: 'post-1_77', commenter_id: '9310077',
              commenter_name: 'Mona Fan', body: 'Mona asks for the price', external_account_id: 'page-pr',
              permalink_url: 'https://facebook.com/post-1?comment=77' }
    comment = Omni::MetaCommentsWebhookService.new.ingest!(channel_config: config, event: event)
    comment.update!(dm_recipient_id: '9310099', dm_message_id: 'dm-mid-9', dm_replied_at: 1.hour.ago)
    comment.conversation.messages.create!(account: workspace, inbox: config.inbox, message_type: :outgoing, content: 'Mona, it is 450',
                                          source_id: 'dm-mid-9')
    fan = comment.conversation.contact
    # The same person in the chat, whom the product does not know to be the same.
    chat_inbox = Inbox.create!(account: workspace, name: 'Chat', channel: Channel::Api.create!(account: workspace))
    chatter = Contact.create!(account: workspace, name: 'Chat person')
    link = ContactInbox.create!(contact: chatter, inbox: chat_inbox, source_id: '9310099')
    chat = Conversation.create!(account: workspace, inbox: chat_inbox, contact: chatter, contact_inbox: link)
    Omni::CommentRules::ChatContext.add!(chat, '9310099')
    chat.messages.create!(account: workspace, inbox: chat_inbox, message_type: :incoming, content: 'Size M', sender: chatter)

    erase!('contact', fan)

    expect(comment.reload).to have_attributes(body: '', commenter_id: nil, permalink_url: nil, commenter_name: "Former customer ##{fan.id}",
                                              dm_recipient_id: nil, dm_message_id: nil)
    expect(chat.messages.order(:id).pluck(:content).last).to eq('Size M')
    expect(places_with('Mona, it is 450', 'dm-mid-9')).to be_empty
    expect { Omni::MetaCommentsWebhookService.new.ingest!(channel_config: config, event: event) }.not_to change(Contact, :count)
    expect(places_with('Mona Fan', 'asks for the price', '9310077')).to be_empty
  end
end
