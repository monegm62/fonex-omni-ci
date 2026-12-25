# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Inbox Messages, 24h WhatsApp Window, Templates & Outbound Initiation',
               type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Messaging Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:wa_channel_cfg) do
    wa_channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: '+15550109001', provider: 'whatsapp_cloud',
      provider_config: {
        'api_key' => 'demo-token', 'phone_number_id' => '10001',
        'business_account_id' => '20001', 'app_secret' => 'demo-meta-app-secret'
      }
    )
    wa_channel.update_column(:message_templates, [
                               {
                                 'name' => 'order_shipped', 'language' => 'en_US', 'category' => 'UTILITY',
                                 'status' => 'APPROVED',
                                 'components' => [{ 'type' => 'BODY', 'text' => 'Hi {{1}}, order {{2}} shipped!' }]
                               },
                               {
                                 'name' => 'draft_pending', 'language' => 'en_US', 'category' => 'MARKETING',
                                 'status' => 'PENDING',
                                 'components' => [{ 'type' => 'BODY', 'text' => 'Not approved' }]
                               }
                             ])
    inbox = Inbox.create!(account: workspace, name: 'Acme WhatsApp', channel: wa_channel)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud',
                                tag: 'acme_wa_p3', brand_label: 'Acme WA')
  end

  let!(:email_channel_cfg) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'email', attrs: { name: 'Acme Mail', tag: 'acme_mail_p3', email: 'desk@acme.demo.local' }
    )
  end

  it 'enforces Messages vs Whisper vs Notes ownership (🔴 1) and 24h WhatsApp reply window (🟠 4)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.wa.agent@demo.local', sub: 'sub-p3-wa-a')
    other_agent, other_h = provision_user(role: 'agent', email: 'p3.wa.other@demo.local', sub: 'sub-p3-wa-o')
    sup, sup_h = provision_user(role: 'supervisor', email: 'p3.wa.sup@demo.local', sub: 'sub-p3-wa-s')
    [agent, other_agent, sup].each { |u| InboxMember.create!(inbox: wa_channel_cfg.inbox, user: u) }

    contact = Contact.create!(account: workspace, name: 'Salma Youssef', phone_number: '+15550101234')
    ci = ContactInbox.create!(contact: contact, inbox: wa_channel_cfg.inbox, source_id: '15550101234')
    conv = Conversation.create!(account: workspace, inbox: wa_channel_cfg.inbox, contact: contact,
                                contact_inbox: ci, assignee: agent)

    # Fresh incoming message -> inside 24h window -> can_reply=true
    incoming = conv.messages.create!(account: workspace, inbox: wa_channel_cfg.inbox, sender: contact,
                                     message_type: :incoming, content: 'Where is my order?')
    get "/api/omni/v1/inbox/conversations/#{conv.id}", headers: agent_h
    expect(response.parsed_body.dig('conversation', 'can_reply')).to be(true)

    # Assignee sends public reply, whisper, and note
    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'message', content: 'Checking now!' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('message', 'mode')).to eq('message')

    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'whisper', content: 'Need supervisor approval on discount' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('message', 'mode')).to eq('whisper')
    expect(response.parsed_body.dig('message', 'private')).to be(true)

    # Supervisor (not assignee) CAN send whisper/note, CANNOT send public message
    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'note', content: 'Approved 10% courtesy credit' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('message', 'mode')).to eq('note')

    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'message', content: 'Should be blocked' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Non-assignee agent cannot send even whisper or note
    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'whisper', content: 'Blocked whisper' }, headers: other_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Expire the 24h customer window -> can_reply=false -> free-form message returns 422 (🟠 4)
    incoming.update_column(:created_at, 26.hours.ago)
    get "/api/omni/v1/inbox/conversations/#{conv.id}", headers: agent_h
    expect(response.parsed_body.dig('conversation', 'can_reply')).to be(false)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'message', content: 'Too late for free-form' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body['error']).to eq('window_expired')

    # Internal whisper still works outside 24h window
    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'whisper', content: 'Will send template instead' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:created)

    # List approved templates and send WhatsApp template outside 24h window
    get "/api/omni/v1/channels/#{wa_channel_cfg.id}/templates", headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['templates'].map { |t| t['name'] }).to eq(['order_shipped'])
    expect(response.parsed_body['templates'].first['variable_count']).to eq(2)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/templates",
         params: { template_name: 'order_shipped', language: 'en_US', body_params: ['Salma', '#AC-99'] },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('message', 'content')).to eq('Hi Salma, order #AC-99 shipped!')
    expect(response.parsed_body.dig('message', 'mode')).to eq('template')

    # Single-pass substitution prevents expanding {{2}} when passed inside param 1 (🟡 12, tested via public API)
    expect(Omni::InboxMessageService.private_method_defined?(:render_template_body)).to be(true)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/templates",
         params: { template_name: 'order_shipped', language: 'en_US', body_params: ['{{2}}', 'ORDER-SECRET-99'] },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    rendered_msg = response.parsed_body.dig('message', 'content')
    expect(rendered_msg).not_to include('Hi ORDER-SECRET-99')
    expect(rendered_msg).to include('order ORDER-SECRET-99 shipped!')
  end

  it 'initiates outbound Email and outbound WhatsApp Template reusing existing contacts with AuditLog (🟡 9)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.out.agent@demo.local', sub: 'sub-p3-out-a')
    InboxMember.create!(inbox: email_channel_cfg.inbox, user: agent)
    InboxMember.create!(inbox: wa_channel_cfg.inbox, user: agent)

    existing_contact = Contact.create!(account: workspace, name: 'Mona Rami',
                                       email: 'Mona.Rami@Example.Test', phone_number: '+15550107777')

    # Invalid email rejected (422)
    post '/api/omni/v1/inbox/outbound/email',
         params: { channel_id: email_channel_cfg.id, to_email: 'not-an-email', subject: 'Hi', body: 'Hello' },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Valid outbound email reuses existing contact (case-insensitive) + logs AuditLog
    expect do
      post '/api/omni/v1/inbox/outbound/email',
           params: { channel_id: email_channel_cfg.id, to_email: 'mona.rami@example.test',
                     subject: 'Invoice Ready', body: 'Attached is your invoice.' },
           headers: agent_h, as: :json
    end.not_to change(Contact, :count)
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('conversation', 'contact', 'id')).to eq(existing_contact.id)
    expect(Omni::AuditLog.where(action: 'inbox.outbound_email_started')).to exist

    # Invalid phone rejected (422)
    post '/api/omni/v1/inbox/outbound/whatsapp-template',
         params: { channel_id: wa_channel_cfg.id, phone_number: '5550107777', template_name: 'order_shipped' },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Valid E.164 outbound template reuses existing contact + logs AuditLog
    expect do
      post '/api/omni/v1/inbox/outbound/whatsapp-template',
           params: { channel_id: wa_channel_cfg.id, phone_number: '+15550107777',
                     template_name: 'order_shipped', language: 'en_US', body_params: ['Mona', '#AC-200'] },
           headers: agent_h, as: :json
    end.not_to change(Contact, :count)
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('message', 'content')).to eq('Hi Mona, order #AC-200 shipped!')
    audited = Omni::AuditLog.where(action: 'inbox.outbound_template_started').last.metadata
    expect(audited).to include('phone_last4' => '…7777', 'template_name' => 'order_shipped')
    expect(audited.to_json).not_to include('5550107777')
  end
end
