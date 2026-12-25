# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 A review: a ticket is not a way to read an out-of-scope contact, and
# the composer flags tell a Collaborator apart (Note only).
RSpec.describe 'Omni API v1 — Collaborator scope through tickets and composer flags', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Scope Demo') }
  let!(:agent) { create(:user, account: workspace, role: :agent) }
  let!(:inbox) { create(:inbox, account: workspace) }
  let!(:collab_h) { sign_in('collaborator', 'scope.collab@demo.local') }
  let!(:collab) { User.find_by!(email: 'scope.collab@demo.local') }
  let!(:workgroup) do
    [agent, collab].each { |user| InboxMember.find_or_create_by!(inbox: inbox, user: user) }
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Scope WG', priority: 1, inbox_ids: [inbox.id], member_ids: [agent.id, collab.id] }
    )
  end
  let!(:conversation) do
    create(:conversation, account: workspace, inbox: inbox, team_id: workgroup.chatwoot_team_id, assignee: agent)
  end
  let!(:outside) { Contact.create!(account: workspace, name: 'Outside Customer', email: 'outside@demo.local') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def sign_in(role, email)
    token = OmniJwtTestHelper.build_token('sub' => "sub-#{email}", 'email' => email, 'name' => 'Scope Demo',
                                          'omni_roles' => ["omni_#{role}"])
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }.tap do |headers|
      get '/api/omni/v1/me', headers: headers
      expect(response).to have_http_status(:ok)
    end
  end

  def own_ticket
    Omni::Ticket.create!(account: workspace, subject: 'Mine', contact: conversation.contact, created_by_user: collab)
  end

  # Fails if TicketService passes @account.contacts to TicketLinkResolver.
  it 'refuses an out-of-scope contact on create' do
    post '/api/omni/v1/tickets', params: { subject: 'Peek', contact_id: outside.id }, headers: collab_h, as: :json

    expect(response).to have_http_status(:unprocessable_entity)
    get "/api/omni/v1/contacts/#{outside.id}", headers: collab_h
    expect(response).to have_http_status(:not_found)
  end

  # Fails for the same reason, through the update path.
  it 'refuses an out-of-scope contact on update and still accepts the current one' do
    ticket = own_ticket

    patch "/api/omni/v1/tickets/#{ticket.id}", params: { contact_id: outside.id }, headers: collab_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
    expect(ticket.reload.contact_id).to eq(conversation.contact_id)

    patch "/api/omni/v1/tickets/#{ticket.id}", params: { contact_id: conversation.contact_id, status: 'pending' },
                                               headers: collab_h, as: :json
    expect(response).to have_http_status(:ok)
  end

  it 'accepts the contact of a conversation in scope' do
    post '/api/omni/v1/tickets', params: { subject: 'Ok', contact_id: conversation.contact_id }, headers: collab_h, as: :json

    expect(response).to have_http_status(:created)
  end

  # Fails without InboxSerializer#composer_rights.
  it 'offers a Collaborator the Note only, even when still recorded as the assignee' do
    conversation.update_columns(assignee_id: collab.id)

    get "/api/omni/v1/inbox/conversations/#{conversation.id}", headers: collab_h

    expect(response.parsed_body['conversation']).to include(
      'can_note' => true, 'can_join' => false, 'can_whisper' => false, 'can_write' => false
    )
  end

  it 'keeps the assigned agent flags as they were, with can_note equal to can_whisper' do
    get "/api/omni/v1/inbox/conversations/#{conversation.id}", headers: sign_in('agent', agent.email)

    expect(response.parsed_body['conversation']).to include(
      'can_note' => true, 'can_join' => false, 'can_whisper' => true, 'can_write' => true
    )
  end
end
