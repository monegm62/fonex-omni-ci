# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — merging two contacts of one person', type: :request do
  include ActiveJob::TestHelper

  let!(:workspace) { Account.create!(name: 'Merge WS') }
  let!(:supervisor) { provision('supervisor') }
  let(:sup_h) { supervisor[1] }
  let!(:whatsapp) { create(:channel_whatsapp, account: workspace, sync_templates: false, validate_provider_config: false) }
  let(:wa_inbox) { whatsapp.inbox }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before { switch(true) }

  def provision(role, tag: role)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-merge-#{tag}", 'email' => "merge.#{tag}@demo.local", 'name' => "Merge #{tag}",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: "merge.#{tag}@demo.local"), headers]
  end

  def switch(on)
    setting = Omni::WorkspaceSetting.find_or_initialize_by(account_id: workspace.id)
    setting.update!(contact_merge_enabled: on)
  end

  def contact(**attrs)
    Contact.create!(account: workspace, name: 'Demo Person', **attrs)
  end

  def wa_link(record, source_id)
    ContactInbox.create!(contact: record, inbox: wa_inbox, source_id: source_id)
  end

  def conversation_for(record, link)
    create(:conversation, account: workspace, inbox: link.inbox, contact: record, contact_inbox: link)
  end

  def duplicates_of(record)
    get "/api/omni/v1/contacts/#{record.id}/duplicates", headers: sup_h
    expect(response).to have_http_status(:ok)
    response.parsed_body['duplicates']
  end

  def merge(keep, other, headers: sup_h)
    post "/api/omni/v1/contacts/#{keep.id}/merge", params: { other_id: other.id, keep_id: keep.id }, headers: headers, as: :json
  end

  describe 'the switch' do
    it 'is Off by default and only an Admin may change it, audited' do
      expect(Omni::WorkspaceSetting.new.contact_merge_enabled).to be(false)
      switch(false)

      patch '/api/omni/v1/livechat-settings', params: { contact_merge_enabled: true }, headers: sup_h, as: :json
      expect(response).to have_http_status(:forbidden)

      _, admin_h = provision('admin')
      patch '/api/omni/v1/livechat-settings', params: { contact_merge_enabled: true }, headers: admin_h, as: :json
      expect(response.parsed_body.dig('livechat_settings', 'contact_merge_enabled')).to be(true)
      audit = Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.contact_merge_switch_updated').last
      expect(audit.metadata).to eq('from' => false, 'to' => true)
    end

    it 'suggests nothing and merges nothing while Off' do
      switch(false)
      a = contact(phone_number: '+201200000567')
      b = contact
      wa_link(b, '201200000567')

      get "/api/omni/v1/contacts/#{a.id}/duplicates", headers: sup_h
      expect(response.parsed_body).to eq('enabled' => false, 'duplicates' => [])
      merge(a, b)
      expect(response).to have_http_status(:unprocessable_entity)
      expect(b.reload).to be_persisted
    end
  end

  describe 'who may merge' do
    it 'refuses Agents and Collaborators' do
      a = contact
      b = contact
      %w[agent collaborator].each do |role|
        _, headers = provision(role)
        merge(a, b, headers: headers)
        expect(response).to have_http_status(:forbidden), role
        get "/api/omni/v1/contacts/#{a.id}/duplicates", headers: headers
        expect(response).to have_http_status(:forbidden), role
      end
    end

    it 'does not reach a contact of another workspace' do
      a = contact
      foreign = Contact.create!(account: Account.create!(name: 'Other'), name: 'Foreign')
      merge(a, foreign)
      expect(response).to have_http_status(:not_found)
      expect(foreign.reload).to be_persisted
    end

    it 'refuses a contact merged with itself' do
      a = contact
      merge(a, a)
      expect(response).to have_http_status(:unprocessable_entity)
      expect(a.reload).to be_persisted
    end
  end

  describe 'suggestions' do
    it 'suggests the contact who writes from the same number on WhatsApp' do
      a = contact(phone_number: '+201200000567')
      b = contact(name: 'Someone Else')
      wa_link(b, '201200000567')

      found = duplicates_of(a)
      expect(found.map { |d| [d.dig('contact', 'id'), d['reasons']] }).to eq([[b.id, ['phone']]])
      expect(duplicates_of(b).map { |d| d.dig('contact', 'id') }).to eq([a.id])
    end

    it 'compares numbers in E.164 with the workspace country' do
      a = contact(phone_number: '+201200000567')
      b = contact
      b.update_columns(phone_number: '01200000567')

      expect(duplicates_of(a).map { |d| d.dig('contact', 'id') }).to eq([b.id])
    end

    it 'suggests the same e-mail address in any case' do
      a = contact(email: 'person@example.test')
      b = contact
      b.update_columns(email: 'Person@Example.test')

      expect(duplicates_of(a).map { |d| [d.dig('contact', 'id'), d['reasons']] }).to eq([[b.id, ['email']]])
    end

    it 'never takes the same name, or what a web visitor only typed, as proof' do
      a = contact(name: 'Mona Adel', phone_number: '+201200000567', email: 'mona@example.test')
      contact(name: 'Mona Adel')
      contact(additional_attributes: { 'unverified_phone' => '+201200000567', 'unverified_email' => 'mona@example.test' })

      expect(duplicates_of(a)).to eq([])
    end

    it 'skips a number that more than two contacts share' do
      a = contact(phone_number: '+201200000567')
      wa_link(contact, '201200000567')
      contact.update_columns(phone_number: '01200000567')

      expect(duplicates_of(a)).to eq([])
    end

    it 'does not suggest a pair that was rejected, from either side' do
      a = contact(phone_number: '+201200000567')
      b = contact
      wa_link(b, '201200000567')

      post "/api/omni/v1/contacts/#{b.id}/duplicates/reject", params: { other_id: a.id }, headers: sup_h, as: :json
      expect(response).to have_http_status(:no_content)
      expect(duplicates_of(a)).to eq([])
      expect(duplicates_of(b)).to eq([])
      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'contact.duplicate_rejected').count).to eq(1)
    end
  end

  describe 'the preview' do
    it 'says field by field what stays, what is filled, what is kept beside it and what is lost' do
      a = contact(name: 'Keep Name', phone_number: '+201200000567', custom_attributes: { 'tier' => 'gold' })
      b = contact(name: 'Other Name', phone_number: '+201200000568', email: 'b@example.test',
                  custom_attributes: { 'tier' => 'silver', 'city_code' => '7' })

      get "/api/omni/v1/contacts/#{a.id}/merge-preview", params: { other_id: b.id, keep_id: a.id }, headers: sup_h

      expect(response).to have_http_status(:ok)
      fields = response.parsed_body['fields'].index_by { |f| f['key'] }
      expect(fields['name']).to include('result' => 'Keep Name', 'outcome' => 'lost')
      expect(fields['phone_number']).to include('result' => '+201200000567', 'outcome' => 'also_kept')
      expect(fields['email']).to include('result' => 'b@example.test', 'outcome' => 'filled')
      expect(fields['custom.tier']).to include('result' => 'gold', 'outcome' => 'lost')
      expect(fields['custom.city_code']).to include('result' => '7', 'outcome' => 'filled')
      expect(b.reload).to be_persisted
    end
  end

  describe 'the merge' do
    let!(:keep) do
      contact(name: 'Keep', phone_number: '+201200000567', custom_attributes: { 'tier' => 'gold', 'agreed' => false },
              additional_attributes: { 'city' => '', 'gender' => 'female' })
    end
    let!(:other) do
      contact(name: 'Other', phone_number: '+201200000568', email: 'other@example.test', identifier: 'ext-9',
              custom_attributes: { 'tier' => 'silver', 'agreed' => true, 'ref' => 'A1' },
              additional_attributes: { 'city' => 'Giza', 'gender' => 'male' })
    end
    let!(:link) { wa_link(other, '201200000568') }
    let!(:conversation) { conversation_for(other, link) }

    it 'moves everything to the contact that stays and removes the other' do
      message = create(:message, account: workspace, inbox: wa_inbox, conversation: conversation, sender: other,
                                 message_type: :incoming)
      note = other.notes.create!(account: workspace, user: supervisor[0], content: 'called')
      csat = CsatSurveyResponse.create!(account: workspace, conversation: conversation, contact: other, message: message, rating: 5)
      ticket = Omni::Ticket.create!(account: workspace, subject: 'T', contact_id: other.id, created_by_user: supervisor[0])
      order = Omni::SalesOrder.create!(account: workspace, contact_id: other.id, external_order_id: 'o-1', ordered_at: Time.current)
      filter = Omni::TicketSavedFilter.create!(account: workspace, created_by_user: supervisor[0], name: 'mine',
                                               filters: { 'contact_id' => other.id.to_s })
      keep.update_labels(['vip'])
      other.update_labels(['new'])

      merge(keep, other)

      expect(response).to have_http_status(:ok), response.body
      expect(Contact.where(id: other.id)).to be_empty
      [conversation, note, csat, ticket, order, link].each { |row| expect(row.reload.contact_id).to eq(keep.id), row.class.name }
      expect(message.reload.sender).to eq(keep)
      expect(filter.reload.filters['contact_id'].to_s).to eq(keep.id.to_s)
      expect(keep.reload.label_list).to contain_exactly('vip', 'new')
    end

    it 'tells open screens that the conversation changed contact' do
      allow(Rails.configuration.dispatcher).to receive(:dispatch).and_call_original

      merge(keep, other)

      expect(Rails.configuration.dispatcher).to have_received(:dispatch)
        .with('conversation.contact_changed', any_args)
      expect(Rails.configuration.dispatcher).to have_received(:dispatch).with('contact.merged', any_args)
    end

    it 'fills only empty fields and keeps the second number, e-mail and identifier visible' do
      third = contact(email: 'third@example.test')
      keep.update!(email: 'keep@example.test')

      merge(keep, other)

      keep.reload
      expect(keep).to have_attributes(name: 'Keep', phone_number: '+201200000567', email: 'keep@example.test',
                                      identifier: 'ext-9')
      expect(keep.custom_attributes).to eq('tier' => 'gold', 'agreed' => false, 'ref' => 'A1')
      expect(keep.additional_attributes).to include('city' => 'Giza', 'gender' => 'female',
                                                    'other_phone_numbers' => ['+201200000568'],
                                                    'other_emails' => ['other@example.test'])
      expect(third.reload).to be_persisted

      get "/api/omni/v1/contacts/#{keep.id}", headers: sup_h
      expect(response.parsed_body['contact']).to include('other_phone_numbers' => ['+201200000568'],
                                                         'other_emails' => ['other@example.test'])
    end

    it 'keeps a blocked state of either contact' do
      other.update!(blocked: true)
      merge(keep, other)
      expect(keep.reload.blocked).to be(true)
    end

    it 'lets an opt-out of either contact cover every number, and withdraws consent' do
      Omni::CampaignOptOut.create!(account: workspace, phone_hmac: Omni::PhoneHmac.for_phone('+201200000568'), source: 'keyword')
      consent = Omni::MarketingConsent.create!(account_id: workspace.id, phone_hmac: Omni::PhoneHmac.for_phone('+201200000567'),
                                               source: 'form', given_at: Time.current)

      merge(keep, other)

      expect(Omni::MarketingOptOutGuard.opted_out?(account_id: workspace.id, recipient: '+201200000567')).to be(true)
      expect(Omni::MarketingOptOutGuard.opted_out?(account_id: workspace.id, recipient: '+201200000568')).to be(true)
      expect(consent.reload.withdrawn_at).to be_present
    end

    it 'keeps a stop of every message a stop of every message, for all numbers' do
      Omni::CampaignOptOut.create!(account: workspace, phone_hmac: Omni::PhoneHmac.for_phone('+201200000568'), source: 'keyword',
                                   all_messages: true)
      Omni::CampaignOptOut.create!(account: workspace, phone_hmac: Omni::PhoneHmac.for_phone('+201200000567'), source: 'keyword')
      merge(keep, other)

      expect(Omni::CampaignOptOut.for_account(workspace.id).pluck(:all_messages)).to eq([true, true])
    end

    it 'records who merged, what was removed and what moved, and audits it' do
      merge(keep, other)

      record = Omni::ContactMerge.where(account_id: workspace.id).sole
      expect(record).to have_attributes(removed_contact_id: other.id, surviving_contact_id: keep.id, user_id: supervisor[0].id)
      expect(record.snapshot['contact']).to include('name' => 'Other', 'phone_number' => '+201200000568', 'identifier' => 'ext-9')
      expect(record.snapshot['survivor_before']).to include('name' => 'Keep')
      expect(record.moved).to include('conversations' => [conversation.id], 'contact_inboxes' => [link.id])
      audit = Omni::AuditLog.where(account_id: workspace.id, action: 'contact.merged').sole
      expect(audit).to have_attributes(actor_user_id: supervisor[0].id, target_id: keep.id.to_s)
      expect(audit.metadata.to_json).not_to include('201200000568')
    end

    it 'changes nothing when a step fails' do
      allow(Omni::AuditLog).to receive(:record!).and_raise(ActiveRecord::StatementInvalid, 'boom')

      merger = Omni::ContactMerger.new(account: workspace, user: supervisor[0])

      expect { merger.merge!(keep_id: keep.id, other_id: other.id) }.to raise_error(ActiveRecord::StatementInvalid)

      expect(conversation.reload.contact_id).to eq(other.id)
      expect(link.reload.contact_id).to eq(other.id)
      expect(Omni::ContactMerge.count).to eq(0)
    end

    it 'forgets the record when the surviving contact is deleted' do
      merge(keep, other)
      conversation.update!(status: :resolved)
      keep.reload.destroy!
      expect(Omni::ContactMerge.count).to eq(0)
    end

    it 'shows the surviving contact to a screen still on the removed one' do
      merge(keep, other)
      get "/api/omni/v1/contacts/#{other.id}", headers: sup_h
      expect(response.parsed_body.dig('contact', 'id')).to eq(keep.id)
    end

    it 'catches a conversation saved against the removed contact while the merge ran' do
      merge(keep, other)
      late = conversation_for(keep, link.reload)
      late.update_columns(contact_id: other.id)

      perform_enqueued_jobs(only: Omni::ContactMergeSweepJob)

      expect(late.reload.contact_id).to eq(keep.id)
    end
  end

  describe 'the old identity afterwards' do
    let!(:keep) { contact(name: 'Keep', phone_number: '+201200000567') }
    let!(:other) do
      contact(name: 'Other', phone_number: '+201200000568', email: 'other@example.test', identifier: 'ext-9')
    end

    def arrive(inbox, source_id, **attrs)
      ContactInboxWithContactBuilder.new(inbox: inbox, source_id: source_id, contact_attributes: { name: 'x', **attrs }).perform
    end

    it 'sends the same WhatsApp number to the surviving contact' do
      link = wa_link(other, '201200000568')
      merge(keep, other)
      expect(arrive(wa_inbox, '201200000568', phone_number: '+201200000568')).to eq(link.reload)
      expect(link.contact_id).to eq(keep.id)
    end

    it 'finds the survivor by a removed number, e-mail or identifier on an inbox the person never used' do
      merge(keep, other)
      inbox = create(:channel_api, account: workspace).inbox

      expect(arrive(inbox, 'n-1', phone_number: '+201200000568').contact_id).to eq(keep.id)
      expect(arrive(create(:channel_api, account: workspace).inbox, 'n-2', email: 'other@example.test').contact_id).to eq(keep.id)
      expect(arrive(create(:channel_api, account: workspace).inbox, 'n-3', identifier: 'ext-9').contact_id).to eq(keep.id)
    end

    it 'signs the old account in to the survivor without bringing its second e-mail forward' do
      keep.update!(email: 'keep@example.test')
      config = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Merge Signed', tag: 'merge_signed', website_url: 'https://shop.demo.local' }
      )
      merge(keep, other)

      link = Omni::WidgetSessionService.new(channel_config: config, web_widget: config.inbox.channel)
                                       .resolve_contact_inbox!({ email: 'other@example.test' }.with_indifferent_access,
                                                               verified_identifier: 'ext-9')

      expect(link.contact_id).to eq(keep.id)
      expect(keep.reload.email).to eq('keep@example.test')
    end

    it 'follows a chain of merges to the last contact' do
      last = contact(name: 'Last')
      merge(keep, other)
      merge(last, keep)
      expect(Omni::ContactMerge.resolve(workspace.id, other.id)).to eq(last.id)
      expect(Omni::ContactMerge.resolve(workspace.id, keep.id)).to eq(last.id)
    end

    it 'keeps an open web chat working with the visitor token it already has' do
      web = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Merge Webchat', tag: 'merge_widget', website_url: 'https://shop.demo.local' }
      ).inbox.channel
      post "/api/omni/v1/widget/#{web.website_token}/sessions", params: { name: 'Visitor' }, as: :json
      token = response.parsed_body['session_token']
      visitor = Contact.find(response.parsed_body.dig('contact', 'id'))

      merge(keep, visitor)
      post "/api/omni/v1/widget/#{web.website_token}/messages",
           params: { content: 'still here' }, headers: { 'X-Omni-Widget-Session' => token }, as: :json

      expect(response).to have_http_status(:created), response.body
      expect(keep.reload.messages.pluck(:content)).to include('still here')
    end
  end
end
