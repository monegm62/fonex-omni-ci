# frozen_string_literal: true

require 'tempfile'
require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Contacts, Contact Tags (::Label), Safe Delete & Async DataImport', type: :request do
  include ActiveJob::TestHelper

  let!(:workspace) { Account.create!(name: 'Acme Contacts Ph5') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => "#{role.capitalize} Crm",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def make_csv_upload(content, filename: 'contacts.csv')
    tf = Tempfile.new(['contacts-import', '.csv'])
    tf.write(content)
    tf.rewind
    Rack::Test::UploadedFile.new(tf.path, 'text/csv', false, original_filename: filename)
  end

  it 'manages Contact Tags over Chatwoot ::Label with batched counts and cross-workspace isolation (🟠 1)' do
    _, agent_h = provision_user(role: 'agent', email: 'p5.tag.a@demo.local', sub: 'sub-p5-tag-a')
    _, sup_h = provision_user(role: 'supervisor', email: 'p5.tag.s@demo.local', sub: 'sub-p5-tag-s')

    # Another workspace shares the same tag string 'vip-tier' (global ActsAsTaggableOn::Tag row)
    other_ws = Account.create!(name: 'Other Tenant Tags')
    other_contact = Contact.create!(account: other_ws, name: 'Other Customer', email: 'other@example.test')
    other_contact.update_labels(['vip-tier'])

    # Agent cannot create/edit/delete tags
    post '/api/omni/v1/contact-tags', params: { name: 'vip-tier', color: '#0C646E' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Supervisor creates tag in ::Label
    post '/api/omni/v1/contact-tags', params: { name: 'vip-tier', color: '#1AB296', description: 'Top accounts' },
                                      headers: sup_h, as: :json
    expect(response).to have_http_status(:created)
    tag_id = response.parsed_body.dig('tag', 'id')
    expect(workspace.labels.find(tag_id).title).to eq('vip-tier')

    c_one = Contact.create!(account: workspace, name: 'Nadia Karim', email: 'nadia@example.test')
    c_two = Contact.create!(account: workspace, name: 'Omar Fathy', email: 'omar@example.test')
    c_one.update_labels(['vip-tier'])
    c_two.update_labels(['vip-tier'])

    get '/api/omni/v1/contact-tags', headers: agent_h
    expect(response).to have_http_status(:ok)
    vip_row = response.parsed_body['tags'].find { |t| t['id'] == tag_id }
    expect(vip_row['contacts_count']).to eq(2)

    # Rename tag -> propagates to this workspace's contacts via Labels::UpdateJob WITHOUT mutating other_ws!
    perform_enqueued_jobs do
      patch "/api/omni/v1/contact-tags/#{tag_id}", params: { name: 'platinum-tier' }, headers: sup_h, as: :json
    end
    expect(response).to have_http_status(:ok)
    expect(c_one.reload.label_list).to include('platinum-tier')
    expect(other_contact.reload.label_list).to include('vip-tier')

    # Delete tag -> removes taggings in this workspace only via Labels::RemoveAssociationsJob
    other_contact.update_labels(['platinum-tier'])
    perform_enqueued_jobs do
      delete "/api/omni/v1/contact-tags/#{tag_id}", headers: sup_h
    end
    expect(response).to have_http_status(:no_content)
    expect(c_one.reload.label_list).not_to include('platinum-tier')
    expect(other_contact.reload.label_list).to include('platinum-tier')
  end

  it 'enforces safe Contact delete rules (online / open conv / open ticket -> 422; preserves tickets + audits counts) (🟠 3)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p5.del.a@demo.local', sub: 'sub-p5-del-a')
    sup, sup_h = provision_user(role: 'supervisor', email: 'p5.del.s@demo.local', sub: 'sub-p5-del-s')
    ch = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Del Web', tag: 'del_web_ph5' }
    )

    # CRUD + Notes
    post '/api/omni/v1/contacts',
         params: { name: 'Hana Nabil', email: 'hana@example.test', phone_number: '+15550101201', country: 'Egypt', tags: %w[gold] },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    contact = Contact.find(response.parsed_body.dig('contact', 'id'))

    post "/api/omni/v1/contacts/#{contact.id}/notes", params: { content: 'Prefers evening callback' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    note_id = response.parsed_body.dig('note', 'id')
    delete "/api/omni/v1/contacts/#{contact.id}/notes/#{note_id}", headers: agent_h
    expect(response).to have_http_status(:no_content)

    # Agent cannot delete contact
    delete "/api/omni/v1/contacts/#{contact.id}", headers: agent_h
    expect(response).to have_http_status(:forbidden)

    # 1. Online contact -> 422
    allow(OnlineStatusTracker).to receive(:get_presence).with(workspace.id, 'Contact', contact.id).and_return('online')
    delete "/api/omni/v1/contacts/#{contact.id}", headers: sup_h
    expect(response).to have_http_status(:unprocessable_entity)
    allow(OnlineStatusTracker).to receive(:get_presence).and_return(nil)

    # 2. Open conversation -> 422
    ci = ContactInbox.create!(contact: contact, inbox: ch.inbox, source_id: 'del-src-1')
    conv = Conversation.create!(account: workspace, inbox: ch.inbox, contact: contact, contact_inbox: ci, status: :open)
    conv.messages.create!(account: workspace, inbox: ch.inbox, sender: contact, message_type: :incoming, content: 'Hi')
    conv.messages.create!(account: workspace, inbox: ch.inbox, sender: agent, message_type: :outgoing, content: 'Hello')
    delete "/api/omni/v1/contacts/#{contact.id}", headers: sup_h
    expect(response).to have_http_status(:unprocessable_entity)

    # Resolve conversation, add open ticket -> 422
    conv.resolved!
    ticket = Omni::Ticket.create!(account: workspace, contact: contact, conversation: conv, subject: 'Billing Check',
                                  status: 'open', created_by_user: sup)
    delete "/api/omni/v1/contacts/#{contact.id}", headers: sup_h
    expect(response).to have_http_status(:unprocessable_entity)

    # Resolve ticket -> preview shows exact counts, delete succeeds, ticket preserved with nil links & audited
    ticket.update!(status: 'resolved')
    get "/api/omni/v1/contacts/#{contact.id}", headers: sup_h
    expect(response).to have_http_status(:ok)
    preview = response.parsed_body.dig('contact', 'delete_preview')
    expect(preview['conversations_count']).to eq(1)
    expect(preview['messages_count']).to eq(2)
    expect(preview['tickets_count']).to eq(1)
    expect(preview['has_open_conversations']).to be(false)
    expect(preview['has_open_tickets']).to be(false)

    delete "/api/omni/v1/contacts/#{contact.id}", headers: sup_h
    expect(response).to have_http_status(:no_content)
    expect(Contact.exists?(contact.id)).to be(false)
    ticket.reload
    expect(ticket.contact_id).to be_nil
    expect(ticket.conversation_id).to be_nil

    audit = Omni::AuditLog.where(account_id: workspace.id, action: 'contact.deleted', target_id: contact.id).last
    expect(audit).to be_present
    expect(audit.metadata).to include('conversations_count' => 1, 'messages_count' => 2, 'tickets_count' => 1)
  end

  it 'runs dry-run preview synchronously and 2,000-row Contact CSV import asynchronously via DataImport (🟠 2)' do
    _, agent_h = provision_user(role: 'agent', email: 'p5.imp.a@demo.local', sub: 'sub-p5-imp-a')
    _, sup_h = provision_user(role: 'supervisor', email: 'p5.imp.s@demo.local', sub: 'sub-p5-imp-s')
    workspace.labels.create!(title: 'imported', color: '#0C646E')

    lines = ['name,email,phone_number,labels']
    1_997.times { |i| lines << "Demo User #{i},demo.imp.#{i}@example.test,+155501#{format('%05d', i)},imported" }
    lines << 'Bad Email,not-an-email,+15550999991,imported'
    lines << 'Bad Phone,bad.phone@example.test,not-a-phone,imported'
    lines << 'Bad Label,bad.lbl@example.test,+15550999993,nonexistent_tag'
    csv_body = "#{lines.join("\n")}\n"

    # Agent gets 403 on import and export
    post '/api/omni/v1/contacts/import', params: { file: make_csv_upload(csv_body), dry_run: 'true' }, headers: agent_h
    expect(response).to have_http_status(:forbidden)
    get '/api/omni/v1/contacts/export', headers: agent_h
    expect(response).to have_http_status(:forbidden)

    # Dry-run validates synchronously without saving anything
    expect do
      post '/api/omni/v1/contacts/import', params: { file: make_csv_upload(csv_body), dry_run: 'true' }, headers: sup_h
    end.not_to change(Contact, :count)
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['total_rows']).to eq(2_000)
    expect(response.parsed_body['error_rows']).to eq(3)

    # Real import creates Chatwoot DataImport (202) and finishes via DataImports::Csv jobs
    import_id = nil
    perform_enqueued_jobs do
      post '/api/omni/v1/contacts/import', params: { file: make_csv_upload(csv_body) }, headers: sup_h
      expect(response).to have_http_status(:accepted)
      import_id = response.parsed_body.dig('import', 'id')
    end

    get "/api/omni/v1/contacts/imports/#{import_id}", headers: sup_h
    expect(response).to have_http_status(:ok)
    imp = response.parsed_body['import']
    expect(imp['status']).to eq('completed_with_errors')
    expect(imp['total_records']).to eq(2_000)
    expect(imp['processed_records']).to eq(1_997)
    expect(imp['errors_count']).to eq(3)
    expect(imp['failed_records_url']).to be_present
    expect(workspace.contacts.count).to eq(1_997)

    # Export contacts XLSX + CSV round-trip back into dry-run import (review 🟡 2: E.164 phones stay valid without leading ')
    get '/api/omni/v1/contacts/export', params: { export_format: 'xlsx', q: 'Demo User 10' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.body.byteslice(0, 2)).to eq('PK')

    get '/api/omni/v1/contacts/export', params: { export_format: 'csv', q: 'Demo User 10' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    exported_csv = response.body
    expect(exported_csv.b).to start_with("\xEF\xBB\xBF".b) # UTF-8 BOM: Excel shows Arabic
    expect(exported_csv).to include('+15550100010')
    expect(exported_csv).not_to include("'+15550100010")

    post '/api/omni/v1/contacts/import', params: { file: make_csv_upload(exported_csv), dry_run: 'true' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['total_rows']).to be >= 1
    expect(response.parsed_body['error_rows']).to eq(0)
  end

  # Review 2026-12-26, B49: deleting the contact deletes its conversations.
  it 'does not let a supervisor delete a contact whose conversations the workgroup limit hides' do
    supervisor, sup_h = provision_user(role: 'supervisor', email: 'p5.hid.s@demo.local', sub: 'sub-p5-hid-s')
    _, admin_h = provision_user(role: 'admin', email: 'p5.hid.ad@demo.local', sub: 'sub-p5-hid-ad')
    inbox = Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Hid Web', tag: 'hid_web_ph5' }).inbox
    sales, complaints = [['Sales', [supervisor.id]], ['Complaints', []]].map do |name, members|
      Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: name, priority: 1, member_ids: members })
    end
    InboxMember.find_or_create_by!(inbox: inbox, user: supervisor)
    contact, own_contact = [complaints, sales].map do |group|
      person = Contact.create!(account: workspace, name: "Customer of #{group.name}")
      contact_inbox = ContactInbox.create!(contact: person, inbox: inbox, source_id: SecureRandom.uuid)
      Conversation.create!(account: workspace, inbox: inbox, contact: person, contact_inbox: contact_inbox,
                           team_id: group.chatwoot_team_id, status: :resolved)
      person
    end
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)

    delete "/api/omni/v1/contacts/#{contact.id}", headers: sup_h
    expect(response).to have_http_status(:forbidden)
    expect(contact.reload.conversations.count).to eq(1)

    delete "/api/omni/v1/contacts/#{own_contact.id}", headers: sup_h
    expect(response).to have_http_status(:no_content)
    delete "/api/omni/v1/contacts/#{contact.id}", headers: admin_h
    expect(response).to have_http_status(:no_content)
  end
end
