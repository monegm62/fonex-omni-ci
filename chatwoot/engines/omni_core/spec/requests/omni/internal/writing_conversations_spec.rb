# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Writing Assistant: omni-ai reads a conversation the way the asking person may see it, with the
# tabs they may write on.
RSpec.describe 'Omni internal API: writing conversations', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Writing') }
  let!(:other_workspace) { Account.create!(name: 'Other Writing') }
  let(:secret) { 'writing-spec-secret-with-enough-characters' }
  let!(:inbox) { Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Writing API') }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_DEFAULT_WORKSPACE_ID: workspace.id.to_s,
                      OMNI_AI_ENABLED: 'false') { example.run }
  end

  def provision_agent(email:, sub:, member: true)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => 'Writing Agent', 'omni_roles' => ['omni_agent'])
    get '/api/omni/v1/me', headers: { 'Authorization' => "Bearer #{token}" }
    user = User.find_by!(email: email)
    InboxMember.create!(inbox: inbox, user: user) if member
    user
  end

  def conversation(assignee:)
    contact = Contact.create!(account: workspace, name: 'Sara Fake')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci, assignee: assignee)
  end

  def say(record, content, type: :incoming, **extra)
    record.messages.create!(account: workspace, inbox: inbox, message_type: type, content: content, **extra)
  end

  def read(record, user, account_id: workspace.id, **params)
    token = Omni::ServiceToken.issue(issuer: 'omni-ai', audience: 'omni-core', account_id: account_id, secret: secret)
    get "/api/omni/internal/v1/writing/conversations/#{record.id}", params: { user_id: user.id, **params },
                                                                    headers: { 'Authorization' => "Bearer #{token}" }
  end

  it 'gives the assignee the public messages and every tab' do
    agent = provision_agent(email: 'writing.agent@demo.local', sub: 'sub-writing-agent')
    record = conversation(assignee: agent)
    first = say(record, 'Where is my order?', sender: record.contact)
    say(record, 'Team only', type: :outgoing, private: true)
    reply = say(record, 'On its way', type: :outgoing, sender: agent)

    read(record, agent)

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to eq(
      'conversation_id' => record.id, 'inbox_id' => inbox.id,
      'can_write' => true, 'can_whisper' => true, 'can_note' => true,
      'messages' => [{ 'id' => first.id, 'role' => 'customer', 'content' => 'Where is my order?' },
                     { 'id' => reply.id, 'role' => 'agent', 'content' => 'On its way' }]
    )
  end

  it 'gives a colleague who can open it the messages but no tab to write on' do
    owner = provision_agent(email: 'writing.owner@demo.local', sub: 'sub-writing-owner')
    colleague = provision_agent(email: 'writing.colleague@demo.local', sub: 'sub-writing-colleague')
    record = conversation(assignee: owner)
    say(record, 'Hi', sender: record.contact)

    read(record, colleague)

    expect(response.parsed_body).to include('can_write' => false, 'can_whisper' => false, 'can_note' => false)
    expect(response.parsed_body['messages'].size).to eq(1)
  end

  it 'gives one customer message longer, and never a private or an agent message by id' do
    agent = provision_agent(email: 'writing.one@demo.local', sub: 'sub-writing-one')
    record = conversation(assignee: agent)
    long = say(record, 'a' * 3000, sender: record.contact)
    say(record, 'later', sender: record.contact)
    note = say(record, 'secret', type: :outgoing, private: true)

    read(record, agent, message_id: long.id)
    expect(response.parsed_body['messages']).to eq([{ 'id' => long.id, 'role' => 'customer', 'content' => 'a' * 3000 }])

    read(record, agent, message_id: note.id)
    expect(response).to have_http_status(:not_found)
  end

  it 'is not found for a person or a workspace that may not open the conversation' do
    agent = provision_agent(email: 'writing.in@demo.local', sub: 'sub-writing-in')
    outsider = provision_agent(email: 'writing.out@demo.local', sub: 'sub-writing-out', member: false)
    record = conversation(assignee: agent)

    read(record, outsider)
    expect(response).to have_http_status(:not_found)

    read(record, agent, account_id: other_workspace.id)
    expect(response).to have_http_status(:not_found)
  end
end
