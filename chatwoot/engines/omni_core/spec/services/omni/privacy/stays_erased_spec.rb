# frozen_string_literal: true

require_relative '../../../omni_privacy_helper'

# An erased customer who writes again is a new contact, and nothing brings the old data back.
RSpec.describe Omni::Privacy::Guards do
  include_context 'with privacy requests'
  include ActionMailbox::TestHelper

  let(:wa_id) { '201200000001' }

  def whatsapp!(id, text: "text #{id}")
    deliver_whatsapp(messages: [{ from: wa_id, id: id, timestamp: Time.current.to_i.to_s, type: 'text', text: { body: text } }],
                     contacts: [{ profile: { name: 'Mona Demo' }, wa_id: wa_id }])
  end

  def deliver_whatsapp(**value)
    metadata = { phone_number_id: whatsapp.provider_config['phone_number_id'], display_phone_number: whatsapp.phone_number.delete('+') }
    change = { field: 'messages', value: { messaging_product: 'whatsapp', metadata: metadata, **value } }
    Webhooks::WhatsappEventsJob.perform_now({ object: 'whatsapp_business_account', phone_number: whatsapp.phone_number,
                                              entry: [{ changes: [change] }] }.with_indifferent_access)
  end

  it 'drops the repeat of an old WhatsApp message, and takes a new one as a new contact' do
    whatsapp!('wamid.OLD', text: 'old words')
    old = Contact.find_by!(phone_number: "+#{wa_id}")
    erase!('contact', old)

    expect { whatsapp!('wamid.OLD', text: 'old words') }.not_to(change { [Contact.count, Message.count, Conversation.count] })
    expect(places_with('old words', wa_id)).to be_empty

    whatsapp!('wamid.NEW', text: 'new words')
    fresh = Contact.find_by!(phone_number: "+#{wa_id}")
    expect(fresh.id).not_to eq(old.id)
    expect(fresh.conversations.sole.messages.incoming.pluck(:content)).to eq(['new words'])
    expect(old.reload).to have_attributes(name: "Former customer ##{old.id}", phone_number: nil)
    expect(old.conversations.sole).to be_resolved
  end

  it 'learns nothing from a late delivery report' do
    whatsapp!('wamid.IN')
    old = Contact.find_by!(phone_number: "+#{wa_id}")
    say(old.conversations.first, 'an answer', message_type: :outgoing, sender: admin, source_id: 'wamid.OUT')
    erase!('contact', old)

    deliver_whatsapp(statuses: [{ id: 'wamid.OUT', status: 'read', timestamp: Time.current.to_i.to_s, recipient_id: wa_id }],
                     contacts: [{ wa_id: wa_id, user_id: 'EG.1234567890' }])

    expect(places_with(wa_id, 'EG.1234567890')).to be_empty
  end

  it 'drops the repeat of a Messenger and an Instagram message' do
    channel = create(:channel_instagram_fb_page, account: workspace, page_id: 'page-privacy', instagram_id: 'ig-privacy')
    page = create(:inbox, account: workspace, greeting_enabled: false, channel: channel)
    api = instance_double(Koala::Facebook::API, get_object: { 'first_name' => 'Mona', 'last_name' => 'Demo', 'name' => 'Mona Demo',
                                                              'id' => 'ig-user-1' }.with_indifferent_access)
    allow(Koala::Facebook::API).to receive(:new).and_return(api)
    messenger = lambda do
      Webhooks::FacebookEventsJob.perform_now({ messaging: { sender: { id: '1000001' }, recipient: { id: 'page-privacy' },
                                                             message: { mid: 'mid.fb', text: 'words' } } }.to_json)
    end
    instagram = lambda do
      message = { sender: { id: 'ig-user-1' }, recipient: { id: 'ig-privacy' }, timestamp: 1, message: { mid: 'mid.ig', text: 'words' } }
      Webhooks::InstagramEventsJob.perform_now([{ id: 'ig-privacy', time: 1, messaging: [message] }.with_indifferent_access])
    end
    [messenger, instagram].each do |deliver|
      expect { deliver.call }.to change { page.contact_inboxes.count }.by(1)
      erase!('contact', page.contact_inboxes.order(:id).last.contact)

      expect { deliver.call }.not_to(change { [Contact.count, ContactInbox.count, Message.count] })
    end
  end

  it 'does not read an old e-mail in again from the mail server, but the same e-mail to another company stays' do
    channel = create(:channel_email, :imap_email, account: workspace)
    other_channel = create(:channel_email, :imap_email, account: Account.create!(name: 'Second Demo'), email: 'second@example.test')
    received = create_inbound_email_from_mail(from: 'mona.mail@example.test', to: 'care@example.test', subject: 'Bill', body: 'old mail',
                                              message_id: '<mail-1@example.test>')
    mail = received.mail
    whole_mail = received.raw_email.blob
    Imap::ImapMailbox.new.process(mail, channel)
    old = Contact.find_by!(account: workspace, email: 'mona.mail@example.test')

    erase!('contact', old)

    expect(ActionMailbox::InboundEmail.exists?(received.id)).to be(false)
    expect(on_disk?(whole_mail)).to be(false)
    expect { Imap::ImapMailbox.new.process(mail, channel) }.not_to(change { [Contact.count, Message.count] })
    fetcher = Imap::FetchEmailService.new(channel: channel)
    expect(fetcher.send(:email_already_present?, channel, 'mail-1@example.test')).to be(true)
    expect(fetcher.send(:email_already_present?, other_channel, 'mail-1@example.test')).to be(false)
    expect { Imap::ImapMailbox.new.process(mail, other_channel) }.to change(Message, :count).by(1)
  end

  it 'starts a web chat visitor again as somebody new, also with the old session in the browser' do
    config = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Web', tag: 'web_pr', website_url: 'https://shop.demo.test',
                                widget_settings: { security: { allowed_domains: 'shop.demo.test' } } }
    )
    sessions = Omni::WidgetSessionService.new(channel_config: config, web_widget: config.inbox.channel)
    link = sessions.resolve_contact_inbox!({ name: 'Mona Web', email: 'mona.web@example.test' })
    old_address = link.source_id
    old_socket = link.pubsub_token
    sessions.create_visitor_message!(contact_inbox: link, content: 'words')

    erase!('contact', link.contact)

    expect(ContactInbox.where(source_id: old_address).or(ContactInbox.where(pubsub_token: old_socket))).to be_empty
    expect(places_with('mona')).to be_empty
  end

  it 'lets nobody freeze a contact by sending the marker of an erase' do
    contact = new_contact(additional_attributes: { 'erased_at' => 'now', 'city' => 'Cairo' })
    sent = { name: 'Mona Two', additional_attributes: { erased_at: 'now' } }.with_indifferent_access
    ContactIdentifyAction.new(contact: contact, params: sent, contact_inbox: conversation_for(contact).contact_inbox).perform

    expect(contact.reload.name).to eq('Mona Two')
    expect(contact.additional_attributes['city']).to eq('Cairo')
    expect(contact.additional_attributes).not_to have_key('erased_at')
  end

  it 'attaches no picture that was still being fetched' do
    contact = new_contact
    copy = Contact.find(contact.id)
    erase!('contact', contact)
    stub_request(:get, 'https://pictures.example.test/mona.png')
      .to_return(status: 200, body: Rails.root.join('spec/assets/avatar.png').binread, headers: { 'Content-Type' => 'image/png' })
    allow(Resolv).to receive(:getaddresses).and_return(['93.184.216.34'])

    Avatar::AvatarFromUrlJob.perform_now(copy, 'https://pictures.example.test/mona.png')

    expect(contact.reload.avatar).not_to be_attached
    expect(contact.additional_attributes.keys).to eq(['erased_at'])
  end

  describe 'a store' do
    let(:phone) { '+201200000042' }
    let(:store) { Omni::StoreConnection.create!(account: workspace, name: 'Shop', platform: 'generic', secret: 'secret-generic') }

    before { Omni::WorkspaceSetting.find_or_initialize_by(account_id: workspace.id).update!(store_events_enabled: true) }

    def event!(type, key, **data)
      event = Omni::StoreEvent.new(account: workspace, store_connection: store, event_type: type, dedupe_key: key, order_ref: 'o-55',
                                   occurred_at: Time.current)
      event.data = { 'phone' => phone, 'email' => email, 'name' => 'Mona Demo', 'total' => '10', 'currency' => 'EGP' }.merge(data)
      event.save!
      Omni::StoreEvents::Processor.new(event).call
      event.reload
    end

    it 'empties its events, and keeps nothing of a later event of the same order' do
      contact = new_contact
      placed = event!('order_placed', 'd-1')
      expect(Omni::SalesOrder.sole.contact_id).to eq(contact.id)

      erase!('contact', contact)

      expect(placed.reload).to have_attributes(encrypted_payload: nil, phone_hmac: nil, email_hmac: nil, reason: 'erased')
      late = event!('order_shipped', 'd-2')
      expect(late).to have_attributes(encrypted_payload: nil, phone_hmac: nil, status: 'skipped', reason: 'erased')
      Omni::StoreEvent.where(reason: 'erased').delete_all
      expect(event!('order_delivered', 'd-3')).to have_attributes(encrypted_payload: nil, reason: 'erased')
      expect(Omni::SalesOrder.sole).to have_attributes(amount_cents: 1000, contact_id: contact.id)
    end

    it 'leaves the events of somebody else, and an order number of another store' do
      other = event!('order_placed', 'd-9', 'phone' => '+15550100060', 'email' => 'omar@example.test', 'name' => 'Omar')
      other.update_columns(order_ref: 'o-99')

      erase!('contact', new_contact)

      expect(other.reload.data['name']).to eq('Omar')
      expect(other.reason).not_to eq('erased')
    end
  end

  it 'takes no name back from a system that posts the order again' do
    contact = new_contact
    params = { external_order_id: 'api-1', source_platform: 'api', amount_cents: 900, currency: 'EGP', contact_id: contact.id,
               metadata: { 'buyer' => 'Mona Demo' } }
    Omni::SalesOrderUpsertService.new(account: workspace, params: params).call
    erase!('contact', contact)

    Omni::SalesOrderUpsertService.new(account: workspace, params: params.merge(amount_cents: 1200)).call

    expect(Omni::SalesOrder.sole).to have_attributes(amount_cents: 1200, metadata: { 'erased' => true })
  end

  it 'refuses to change, note or delete the erased contact, and to merge it' do
    contact = new_contact
    other = Contact.create!(account: workspace, name: 'Omar Demo')
    erase!('contact', contact)
    contacts = Omni::ContactService.new(account: workspace, user: admin, role: 'admin')
    contact.reload

    expect { contacts.update!(contact, name: 'Mona') }.to raise_error(Omni::ContactService::ValidationError)
    expect { contacts.create_note!(contact, content: 'Mona') }.to raise_error(Omni::ContactService::ValidationError)
    expect { contacts.destroy!(contact) }.to raise_error(Omni::ContactService::ValidationError)
    expect { Omni::ContactMerger.new(account: workspace, user: admin).merge!(keep_id: contact.id, other_id: other.id) }
      .to raise_error(Omni::ContactMerger::Error)
  end

  it 'gives the nightly AI jobs nothing to read' do
    contact = new_contact
    row = conversation_for(contact, status: :resolved)
    say(row, 'words')
    erase!('contact', contact)

    expect(Conversation.omni_not_erased.where(id: row.id)).to be_empty
  end
end
