# frozen_string_literal: true

require 'tempfile'
require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Tickets, Export Security, Customer 360, Canned Responses & Web Push',
               type: :request do
  let!(:workspace) { Account.create!(name: 'Acme 360 Demo') }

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

  def make_uploaded_file(content:, filename:, content_type:)
    tf = Tempfile.new([File.basename(filename, '.*'), File.extname(filename)])
    tf.binmode
    tf.write(content)
    tf.rewind
    Rack::Test::UploadedFile.new(tf.path, content_type, true, original_filename: filename)
  end

  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Acme Web 360', tag: 'acme_360_web' }
    )
  end

  it 'allocates sequential ticket numbers, sanitizes HTML, validates real blob uploads (🟠 3), and survives counter race (🟠 6)' do
    _, agent_h = provision_user(role: 'agent', email: 'p3.tkt.a@demo.local', sub: 'sub-p3-tkt-a')
    contact = Contact.create!(account: workspace, name: 'Rami Khaled', email: 'rami@example.test')

    # Real multipart PDF upload stored via ActiveStorage (🟠 3)
    pdf_upload = make_uploaded_file(
      content: "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n",
      filename: 'invoice.pdf',
      content_type: 'application/pdf'
    )
    post '/api/omni/v1/tickets',
         params: {
           contact_id: contact.id,
           subject: 'Billing Adjustment',
           description_html: '<p>Hello <b>Rami</b><script>alert(1)</script><img src=x onerror=alert(2)></p>',
           priority: 'high',
           category: 'Billing',
           tags: %w[billing priority],
           attachments: [pdf_upload]
         },
         headers: agent_h
    expect(response).to have_http_status(:created)
    t1 = response.parsed_body['ticket']
    expect(t1['ticket_number']).to eq(1001)
    expect(t1['display_number']).to eq('TKT-1001')
    expect(t1['description_html']).to include('<b>Rami</b>')
    expect(t1['description_html']).not_to include('<script')
    expect(t1['description_html']).not_to include('onerror')
    expect(t1['attachments'].size).to eq(1)
    expect(t1['attachments'].first['content_type']).to eq('application/pdf')
    expect(t1['attachments'].first['download_url']).to include('/rails/active_storage/')
    expect(Omni::Ticket.find(t1['id']).ticket_attachments.first.file).to be_attached

    # Simulated concurrent RecordNotUnique on counter creation uses savepoint without aborting outer tx (🟠 6)
    fresh_account = Account.create!(name: 'Race Counter Demo')
    Omni::TicketCounter.create!(account_id: fresh_account.id, last_number: 1000)
    allow(Omni::TicketCounter).to receive(:exists?).with(account_id: fresh_account.id).and_return(false)
    allow(Omni::TicketCounter).to receive(:create!).and_raise(ActiveRecord::RecordNotUnique.new('duplicate key'))
    allocated = ActiveRecord::Base.transaction { Omni::TicketCounter.allocate_next!(fresh_account.id) }
    expect(allocated).to eq(1001)
    allow(Omni::TicketCounter).to receive(:exists?).and_call_original
    allow(Omni::TicketCounter).to receive(:create!).and_call_original

    # Sequential number 1002
    post '/api/omni/v1/tickets',
         params: { contact_id: contact.id, subject: 'Second Ticket' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('ticket', 'ticket_number')).to eq(1002)
    expect(response.parsed_body.dig('ticket', 'display_number')).to eq('TKT-1002')

    # Oversized real file (> 10 MB) rejected on blob and rolls back ticket (🟠 3)
    huge_upload = make_uploaded_file(
      content: 'A' * (10.megabytes + 64),
      filename: 'huge.txt',
      content_type: 'text/plain'
    )
    expect do
      post '/api/omni/v1/tickets',
           params: { contact_id: contact.id, subject: 'Too Big', attachments: [huge_upload] },
           headers: agent_h
    end.not_to change(Omni::Ticket, :count)
    expect(response).to have_http_status(:unprocessable_entity)

    # Disallowed real executable upload rejected on blob (🟠 3)
    exe_upload = make_uploaded_file(
      content: "MZ\x90\x00\x03\x00\x00\x00",
      filename: 'evil.exe',
      content_type: 'application/x-msdownload'
    )
    expect do
      post '/api/omni/v1/tickets',
           params: { contact_id: contact.id, subject: 'Bad MIME', attachments: [exe_upload] },
           headers: agent_h
    end.not_to change(Omni::Ticket, :count)
    expect(response).to have_http_status(:unprocessable_entity)

    # List tickets filtered by contact
    get '/api/omni/v1/tickets', params: { contact_id: contact.id }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['tickets'].size).to eq(2)
  end

  it 'rejects foreign-workspace IDs on ticket creation (🔴 2) and scopes GET /tickets for agents (🟡 10)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.tkt.iso@demo.local', sub: 'sub-p3-tkt-iso')
    admin, admin_h = provision_user(role: 'admin', email: 'p3.tkt.adm@demo.local', sub: 'sub-p3-tkt-adm')

    other_ws = Account.create!(name: 'Foreign Workspace')
    other_contact = Contact.create!(account: other_ws, name: 'Foreign Person', email: 'foreign@example.test')
    other_ch = Omni::ChannelProvisioner.new(account: other_ws).create!(
      kind: 'webchat', attrs: { name: 'Foreign Web', tag: 'foreign_web' }
    )
    other_user = User.create!(
      email: 'foreign.agent@demo.local', name: 'Foreign Agent',
      password: "Pwd!#{SecureRandom.hex(12)}", confirmed_at: Time.current
    )
    AccountUser.create!(account: other_ws, user: other_user, role: :agent)
    other_wg = Omni::WorkgroupManager.new(account: other_ws).create!(
      attrs: { name: 'Foreign WG', priority: 1 }, actor: other_user
    )

    # Cross-tenant contact_id, inbox_id, assignee_id, workgroup_id all return 422 and create nothing (🔴 2)
    [
      { subject: 'Bad Contact', contact_id: other_contact.id },
      { subject: 'Bad Inbox', inbox_id: other_ch.inbox_id },
      { subject: 'Bad Assignee', assignee_id: other_user.id },
      { subject: 'Bad WG', workgroup_id: other_wg.id }
    ].each do |bad_params|
      expect do
        post '/api/omni/v1/tickets', params: bad_params, headers: agent_h, as: :json
      end.not_to change(Omni::Ticket, :count)
      expect(response).to have_http_status(:unprocessable_entity)
    end

    # Model-level validation also blocks cross-account writes directly (🔴 2)
    invalid_ticket = Omni::Ticket.new(account: workspace, subject: 'Direct Model Check', contact_id: other_contact.id)
    expect(invalid_ticket).not_to be_valid
    expect(invalid_ticket.errors[:contact_id]).to be_present

    # Ticket linked to a conversation in an inbox agent cannot access is hidden from agent GET /tickets (🟡 10)
    secret_ch = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Restricted Web', tag: 'restricted_web' }
    )
    shared_contact = Contact.create!(account: workspace, name: 'Shared Contact', email: 'shared@example.test')
    ci = ContactInbox.create!(contact: shared_contact, inbox: secret_ch.inbox, source_id: 'secret-src')
    secret_conv = Conversation.create!(account: workspace, inbox: secret_ch.inbox, contact: shared_contact,
                                       contact_inbox: ci, assignee: admin)
    secret_ticket = Omni::TicketService.new(account: workspace, user: admin, role: 'admin').create!(
      conversation_id: secret_conv.id, subject: 'Confidential Escalation'
    )

    get '/api/omni/v1/tickets', params: { contact_id: shared_contact.id }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['tickets'].map { |t| t['id'] }).not_to include(secret_ticket.id)

    get '/api/omni/v1/tickets', params: { contact_id: shared_contact.id }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['tickets'].map { |t| t['id'] }).to include(secret_ticket.id)
    expect(agent).to be_present
  end

  it 'exports txt/json/csv with formula neutralisation and supervisor-only internal notes (🟡 8) + Customer 360' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.exp.a@demo.local', sub: 'sub-p3-exp-a')
    sup, sup_h = provision_user(role: 'supervisor', email: 'p3.exp.s@demo.local', sub: 'sub-p3-exp-s')
    [agent, sup].each { |u| InboxMember.create!(inbox: web_channel.inbox, user: u) }

    contact = Contact.create!(account: workspace, name: 'Yara Adel', email: 'yara@example.test')
    ci = ContactInbox.create!(contact: contact, inbox: web_channel.inbox, source_id: 'yara-src')
    conv = Conversation.create!(account: workspace, inbox: web_channel.inbox, contact: contact,
                                contact_inbox: ci, assignee: agent)
    conv.messages.create!(account: workspace, inbox: web_channel.inbox, sender: contact,
                          message_type: :incoming, content: '=SUM(A1:A2) potential injection')
    conv.messages.create!(account: workspace, inbox: web_channel.inbox, sender: agent,
                          message_type: :outgoing, private: true, content: 'Confidential internal whisper',
                          content_attributes: { 'omni_kind' => 'whisper' })

    get "/api/omni/v1/inbox/conversations/#{conv.id}/export", params: { export_format: 'csv' }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.body).to include("'=SUM(A1:A2)")
    expect(response.body.b).to start_with("\xEF\xBB\xBF".b) # UTF-8 BOM: Excel shows Arabic
    expect(response.body).not_to include('Confidential internal whisper')

    get "/api/omni/v1/inbox/conversations/#{conv.id}/export",
        params: { export_format: 'csv', include_internal: 'true' }, headers: agent_h
    expect(response).to have_http_status(:forbidden)

    get "/api/omni/v1/inbox/conversations/#{conv.id}/export",
        params: { export_format: 'json', include_internal: 'true' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.body).to include('Confidential internal whisper')

    get "/api/omni/v1/inbox/conversations/#{conv.id}/export", params: { export_format: 'txt' }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.body).to include('Conversation #')

    get "/api/omni/v1/inbox/conversations/#{conv.id}/sessions", headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['sessions'].size).to eq(1)

    get "/api/omni/v1/inbox/conversations/#{conv.id}/attachments", headers: agent_h
    expect(response).to have_http_status(:ok)

    get "/api/omni/v1/inbox/conversations/#{conv.id}/troubleshoot", headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['can_reply']).to be(true)

    get "/api/omni/v1/inbox/conversations/#{conv.id}/flows-audit", headers: agent_h
    expect(response).to have_http_status(:ok)

    patch "/api/omni/v1/inbox/conversations/#{conv.id}/contact",
          params: { name: 'Yara Adel Updated', country: 'Egypt', gender: 'Female', tags: %w[vip] },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('contact', 'country')).to eq('Egypt')
    expect(response.parsed_body.dig('contact', 'tags')).to include('vip')
  end

  it 'manages canned responses with RBAC, registers Web Push (🟡 5), and blocks cross-user push takeover (🟠 5)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.push.a@demo.local', sub: 'sub-p3-push-a')
    sup, sup_h = provision_user(role: 'supervisor', email: 'p3.push.s@demo.local', sub: 'sub-p3-push-s')

    post '/api/omni/v1/canned-responses', params: { short_code: 'hi', content: 'Hello!' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/canned-responses',
         params: { short_code: 'greet', content: 'Welcome to Acme Support!' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:created)
    cr_id = response.parsed_body.dig('canned_response', 'id')

    get '/api/omni/v1/canned-responses', params: { q: 'greet' }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['canned_responses'].map { |r| r['short_code'] }).to eq(['greet'])

    patch "/api/omni/v1/canned-responses/#{cr_id}", params: { content: 'Updated greeting' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:ok)

    delete "/api/omni/v1/canned-responses/#{cr_id}", headers: sup_h
    expect(response).to have_http_status(:no_content)

    get '/api/omni/v1/push-subscriptions/vapid-key', headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['public_key']).to be_present

    post '/api/omni/v1/push-subscriptions',
         params: { endpoint: 'http://169.254.169.254/latest/meta-data', keys: { p256dh: 'abc', auth: 'def' } },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    endpoint = 'https://fcm.googleapis.com/fcm/send/demo-sub-token-001'
    post '/api/omni/v1/push-subscriptions',
         params: { endpoint: endpoint, keys: { p256dh: 'demo-p256dh', auth: 'demo-auth' } },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    sub_id = response.parsed_body.dig('subscription', 'id')
    expect(agent.notification_subscriptions.browser_push.count).to eq(1)
    setting = NotificationSetting.find_by!(account: workspace, user: agent)
    expect(setting.push_conversation_assignment?).to be(true)

    # Another user CANNOT hijack agent's push subscription endpoint (🟠 5)
    post '/api/omni/v1/push-subscriptions',
         params: { endpoint: endpoint, keys: { p256dh: 'stolen-key', auth: 'stolen-auth' } },
         headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)
    expect(NotificationSubscription.find(sub_id).user_id).to eq(agent.id)
    expect(sup.notification_subscriptions.browser_push.count).to eq(0)

    delete '/api/omni/v1/push-subscriptions', params: { endpoint: endpoint }, headers: agent_h, as: :json
    expect(response).to have_http_status(:no_content)
    expect(agent.notification_subscriptions.browser_push.count).to eq(0)
  end
end
