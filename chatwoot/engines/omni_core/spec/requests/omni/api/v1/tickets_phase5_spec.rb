# frozen_string_literal: true

require 'tempfile'
require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Phase 5 Ticketing, Saved Filters, Pasted Uploads & Export', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Ticketing Ph5') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => "#{role.capitalize} Ph5",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def make_upload(content:, filename:, content_type:)
    tf = Tempfile.new([File.basename(filename, '.*'), File.extname(filename)])
    tf.binmode
    tf.write(content)
    tf.rewind
    Rack::Test::UploadedFile.new(tf.path, content_type, true, original_filename: filename)
  end

  it 'supports full Ticket CRUD, options, pasted image uploads, strict img sanitizer, and 24h blob purge (🟡 6, 🟡 8)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p5.tkt.a@demo.local', sub: 'sub-p5-tkt-a')
    sup, sup_h = provision_user(role: 'supervisor', email: 'p5.tkt.s@demo.local', sub: 'sub-p5-tkt-s')
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Support Tier 1', priority: 1, member_ids: [agent.id, sup.id] }, actor: sup
    )
    contact = Contact.create!(account: workspace, name: 'Tariq Mansour', email: 'tariq@example.test')

    get '/api/omni/v1/tickets/options', headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['types']).to include('problem', 'task', 'question', 'inquiry')
    expect(response.parsed_body['workgroups'].map { |w| w['id'] }).to include(wg.id)

    # Pre-create clipboard image upload (🟡 6)
    png_bytes = "\x89PNG\r\n\x1A\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xDE".b
    png_upload = make_upload(content: png_bytes, filename: 'screen.png', content_type: 'image/png')
    post '/api/omni/v1/tickets/uploads', params: { file: png_upload }, headers: agent_h
    expect(response).to have_http_status(:created)
    upload_info = response.parsed_body['upload']
    expect(upload_info['url']).to start_with('/rails/active_storage/blobs/')

    # Non-image rejected on /tickets/uploads
    txt_upload = make_upload(content: 'hello', filename: 'notes.txt', content_type: 'text/plain')
    post '/api/omni/v1/tickets/uploads', params: { file: txt_upload }, headers: agent_h
    expect(response).to have_http_status(:unprocessable_entity)

    # Create standalone ticket with pasted image + unsafe image vectors (🟡 6)
    html = [
      "<p>See screenshot: <img src=\"#{upload_info['url']}\" alt=\"shot\" onerror=\"alert(1)\"></p>",
      '<img src="//evil.test/rails/active_storage/blobs/redirect/abc/x.png">',
      '<img src="https://evil.test/track.png">',
      '<img src="data:image/png;base64,AAAA">'
    ].join
    post '/api/omni/v1/tickets',
         params: {
           subject: 'Checkout failure',
           description_html: html,
           ticket_type: 'problem',
           priority: 'urgent',
           status: 'open',
           workgroup_id: wg.id,
           assignee_id: agent.id,
           contact_id: contact.id,
           due_at: 2.days.ago.iso8601,
           pending_blob_signed_ids: [upload_info['signed_id']]
         },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    tkt = response.parsed_body['ticket']
    expect(tkt['ticket_type']).to eq('problem')
    expect(tkt['overdue']).to be(true)
    expect(tkt['attachments'].size).to eq(1)
    expect(tkt['description_html']).to include(upload_info['url'])
    expect(tkt['description_html']).not_to include('evil.test')
    expect(tkt['description_html']).not_to include('data:image')
    expect(tkt['description_html']).not_to include('onerror')

    # Cross-workspace pending blob signed_id rejected
    other_ws = Account.create!(name: 'Other Blob WS')
    other_blob = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new(png_bytes), filename: 'other.png', content_type: 'image/png',
      metadata: { omni_purpose: Omni::PurgeUnattachedUploadsJob::PENDING_PURPOSE, omni_account_id: other_ws.id }
    )
    post '/api/omni/v1/tickets',
         params: { subject: 'Hijack attempt', pending_blob_signed_ids: [other_blob.signed_id] },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # 24h unattached blob sweep purges only stale ticket_pending_upload blobs (🟡 6)
    stale_blob = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new(png_bytes), filename: 'stale.png', content_type: 'image/png',
      metadata: { omni_purpose: Omni::PurgeUnattachedUploadsJob::PENDING_PURPOSE, omni_account_id: workspace.id }
    )
    stale_blob.update_column(:created_at, 30.hours.ago)
    fresh_blob = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new(png_bytes), filename: 'fresh.png', content_type: 'image/png',
      metadata: { omni_purpose: Omni::PurgeUnattachedUploadsJob::PENDING_PURPOSE, omni_account_id: workspace.id }
    )
    other_purpose_blob = ActiveStorage::Blob.create_and_upload!(
      io: StringIO.new(png_bytes), filename: 'chatwoot.png', content_type: 'image/png',
      metadata: {}
    )
    other_purpose_blob.update_column(:created_at, 30.hours.ago)

    # SQL pre-filter excludes unrelated unattached blobs before find_each (review 🟡 4)
    scope = Omni::PurgeUnattachedUploadsJob.new.stale_pending_blobs_scope
    expect(scope.to_sql).to include('ticket_pending_upload')
    expect(scope.pluck(:id)).to eq([stale_blob.id])

    purged = Omni::PurgeUnattachedUploadsJob.perform_now
    expect(purged).to eq(1)
    expect(ActiveStorage::Blob.exists?(fresh_blob.id)).to be(true)
    expect(ActiveStorage::Blob.exists?(other_purpose_blob.id)).to be(true)

    # Update + attachment add/remove
    patch "/api/omni/v1/tickets/#{tkt['id']}",
          params: { status: 'in_progress', ticket_type: 'task' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('ticket', 'status')).to eq('in_progress')

    extra_pdf = make_upload(content: '%PDF-1.4', filename: 'extra.pdf', content_type: 'application/pdf')
    post "/api/omni/v1/tickets/#{tkt['id']}/attachments", params: { attachments: [extra_pdf] }, headers: agent_h
    expect(response).to have_http_status(:created)
    att_id = response.parsed_body['attachments'].first['id']

    get "/api/omni/v1/tickets/#{tkt['id']}", headers: agent_h
    expect(response.parsed_body['ticket']).to include('can_edit' => true, 'can_delete_attachments' => true)

    # The file goes only after the commit: a deletion that is rolled back keeps it.
    allow(Omni::AuditLog).to receive(:record!).and_raise(StandardError, 'audit failure')
    expect do
      delete "/api/omni/v1/tickets/#{tkt['id']}/attachments/#{att_id}", headers: agent_h
    end.not_to have_enqueued_job(ActiveStorage::PurgeJob)
    expect(Omni::TicketAttachment.find(att_id).file).to be_attached
    allow(Omni::AuditLog).to receive(:record!).and_call_original

    expect do
      delete "/api/omni/v1/tickets/#{tkt['id']}/attachments/#{att_id}", headers: agent_h
    end.to have_enqueued_job(ActiveStorage::PurgeJob).exactly(:once)
    expect(response).to have_http_status(:no_content)
    expect(Omni::AuditLog.find_by!(action: 'ticket.attachment_deleted', target_id: tkt['id'].to_s).metadata)
      .to include('file_name' => 'extra.pdf', 'ticket_number' => tkt['ticket_number'])

    # Delete ticket: agent forbidden; failed transaction does NOT enqueue PurgeJob (review 🟡 3);
    # committed delete purges attachments after commit & logs ticket.deleted (🟡 8)
    delete "/api/omni/v1/tickets/#{tkt['id']}", headers: agent_h
    expect(response).to have_http_status(:forbidden)

    allow(Omni::AuditLog).to receive(:record!).and_raise(StandardError, 'audit failure')
    expect do
      delete "/api/omni/v1/tickets/#{tkt['id']}", headers: sup_h
    end.not_to have_enqueued_job(ActiveStorage::PurgeJob)
    expect(response).to have_http_status(:internal_server_error)
    expect(Omni::Ticket.exists?(tkt['id'])).to be(true)
    allow(Omni::AuditLog).to receive(:record!).and_call_original

    expect do
      delete "/api/omni/v1/tickets/#{tkt['id']}", headers: sup_h
    end.to have_enqueued_job(ActiveStorage::PurgeJob)
    expect(response).to have_http_status(:no_content)
    audit = Omni::AuditLog.where(account_id: workspace.id, action: 'ticket.deleted', target_id: tkt['id']).last
    expect(audit).to be_present
    expect(audit.metadata['attachments_count']).to eq(1)
  end

  it 'enforces Overdue definition, Saved Filter scope intersection, and 10k Export cap + neutralization (🟡 8)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p5.flt.a@demo.local', sub: 'sub-p5-flt-a')
    sup_a, sup_a_h = provision_user(role: 'supervisor', email: 'p5.flt.sa@demo.local', sub: 'sub-p5-flt-sa')
    admin, admin_h = provision_user(role: 'admin', email: 'p5.flt.adm@demo.local', sub: 'sub-p5-flt-adm')

    Omni::WorkspaceSetting.create!(account: workspace, filter_by_assigned_workgroup: true)
    wg_a = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Alpha WG', priority: 1, member_ids: [sup_a.id, agent.id] }, actor: admin
    )
    wg_b = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Beta Secret WG', priority: 2, member_ids: [admin.id] }, actor: admin
    )

    t_overdue = Omni::Ticket.create!(account: workspace, subject: '=SUM(A1:A2) Overdue', status: 'open',
                                     priority: 'urgent', workgroup: wg_a, assignee: agent,
                                     created_by_user: admin, due_at: 1.day.ago)
    t_resolved_past = Omni::Ticket.create!(account: workspace, subject: 'Resolved Past Due', status: 'resolved',
                                           priority: 'medium', workgroup: wg_a, assignee: agent,
                                           created_by_user: admin, due_at: 2.days.ago)
    t_future = Omni::Ticket.create!(account: workspace, subject: 'Future Ticket', status: 'open',
                                    priority: 'low', workgroup: wg_a, assignee: agent,
                                    created_by_user: admin, due_at: 2.days.from_now)
    t_secret = Omni::Ticket.create!(account: workspace, subject: 'Beta Confidential', status: 'open',
                                    priority: 'urgent', workgroup: wg_b, assignee: admin,
                                    created_by_user: admin, due_at: 1.day.ago)

    # Overdue quick filter excludes resolved/closed and future due_at (🟡 8)
    get '/api/omni/v1/tickets', params: { quick_filter: 'overdue' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    ids = response.parsed_body['tickets'].map { |t| t['id'] }
    expect(ids).to contain_exactly(t_overdue.id, t_secret.id)
    expect(ids).not_to include(t_resolved_past.id, t_future.id)

    # Agent cannot create shared saved filter (403)
    post '/api/omni/v1/tickets/saved-filters',
         params: { name: 'Shared Hack', is_shared: true, filters: { status: 'open' } },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Admin shares a filter targeting wg_b -> restricted supervisor sup_a NEVER widens scope (🟡 8)
    post '/api/omni/v1/tickets/saved-filters',
         params: { name: 'Beta Queue', is_shared: true, filters: { workgroup_id: wg_b.id } },
         headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    shared_filter_id = response.parsed_body.dig('saved_filter', 'id')

    get '/api/omni/v1/tickets', params: { saved_filter_id: shared_filter_id }, headers: sup_a_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['tickets']).to be_empty

    # Agent personal saved filter works
    post '/api/omni/v1/tickets/saved-filters',
         params: { name: 'My Urgent', is_shared: false, filters: { priority: 'urgent' } },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    personal_id = response.parsed_body.dig('saved_filter', 'id')
    get '/api/omni/v1/tickets/saved-filters', headers: agent_h
    expect(response.parsed_body['saved_filters'].map { |f| f['id'] }).to include(personal_id, shared_filter_id)
    delete "/api/omni/v1/tickets/saved-filters/#{personal_id}", headers: agent_h
    expect(response).to have_http_status(:no_content)

    # Export CSV with formula neutralization + 10,000-row cap headers (🟡 8)
    stub_const('Omni::TicketExportService::MAX_EXPORT_ROWS', 2)
    get '/api/omni/v1/tickets/export', params: { export_format: 'csv' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.headers['X-Omni-Export-Truncated']).to eq('true')
    expect(response.headers['X-Omni-Export-Limit']).to eq('2')
    expect(response.headers['X-Omni-Export-Total']).to eq('4')
    expect(response.body.lines.size).to eq(3) # 1 header + 2 capped rows
    expect(response.body.b).to start_with("\xEF\xBB\xBF".b) # UTF-8 BOM: Excel shows Arabic

    get '/api/omni/v1/tickets/export', params: { export_format: 'csv', q: 'SUM' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.body).to include("'=SUM(A1:A2) Overdue")

    get '/api/omni/v1/tickets/export', params: { export_format: 'xlsx' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.content_type).to include('spreadsheetml.sheet')
    expect(response.body.byteslice(0, 2)).to eq('PK')
  end
end
