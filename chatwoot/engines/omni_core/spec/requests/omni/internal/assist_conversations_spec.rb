# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Agent Assist (Phase 7 add-on, wayfinder #26): omni-ai reads the conversation a
# human agent asked a suggested reply for. Same visibility as the Unified Inbox;
# only public customer / AI Agent / agent messages.
RSpec.describe 'Omni internal API — Agent Assist conversation', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Assist') }
  let!(:other_workspace) { Account.create!(name: 'Other Assist') }
  let(:secret) { 'assist-spec-secret-with-enough-characters' }
  let!(:inbox) { Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Assist API') }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_DEFAULT_WORKSPACE_ID: workspace.id.to_s,
                      OMNI_AI_ENABLED: 'false') { example.run }
  end

  def service_headers(account_id, issuer: 'omni-ai')
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: account_id,
                                                            secret: secret)}" }
  end

  def provision_agent(email:, sub:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => 'Assist Agent',
                                          'omni_roles' => ['omni_agent'])
    get '/api/omni/v1/me', headers: { 'Authorization' => "Bearer #{token}" }
    user = User.find_by!(email: email)
    InboxMember.create!(inbox: inbox, user: user)
    user
  end

  def conversation(assignee:)
    contact = Contact.create!(account: workspace, name: 'Sara Fake')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci, assignee: assignee)
  end

  def read(record, user, account_id: workspace.id, **params)
    get "/api/omni/internal/v1/assist/conversations/#{record.id}", params: { user_id: user.id, **params },
                                                                   headers: service_headers(account_id)
  end

  it 'returns the public transcript, the assignee flag and the latest customer message' do
    agent = provision_agent(email: 'assist.agent@demo.local', sub: 'sub-assist-agent')
    record = conversation(assignee: agent)
    first = record.messages.create!(account: workspace, inbox: inbox, message_type: :incoming, sender: record.contact,
                                    content: 'Is the Nova Book 14 in stock?')
    record.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, content: 'Team only', private: true)
    last = record.messages.create!(account: workspace, inbox: inbox, message_type: :incoming, sender: record.contact,
                                   content: 'And the price?')

    read(record, agent)

    expect(response).to have_http_status(:ok)
    body = response.parsed_body
    expect(body).to include('conversation_id' => record.id, 'inbox_id' => inbox.id, 'is_assignee' => true,
                            'human_replied' => false, 'last_customer_message_id' => last.id)
    expect(body['messages']).to eq([
                                     { 'id' => first.id, 'role' => 'customer', 'content' => 'Is the Nova Book 14 in stock?' },
                                     { 'id' => last.id, 'role' => 'customer', 'content' => 'And the price?' }
                                   ])
  end

  # Review 2026-12-26, B1: a notice sent at night counted as the agent's answer, so the agent got no draft.
  it 'does not take a notice, a campaign or a rule for an answer of a person' do
    agent = provision_agent(email: 'assist.night@demo.local', sub: 'sub-assist-night')
    record = conversation(assignee: agent)
    shared = { account: workspace, inbox: inbox }
    record.messages.create!(**shared, message_type: :incoming, sender: record.contact, content: 'Hi')
    notice = { content: 'We are closed', content_attributes: { 'omni_kind' => 'out_of_hours' } }
    campaign = { sender: agent, content: 'Sale', additional_attributes: { 'campaign_id' => 9 } }
    [notice, campaign].each { |attrs| record.messages.create!(**shared, message_type: :outgoing, **attrs) }
    allow(Omni::VoiceTranscription).to receive(:pending?).and_return(true)

    read(record, agent)
    expect(response.parsed_body['messages'].pluck('role')).to eq(%w[customer notice notice])
    expect(response.parsed_body).to include('human_replied' => false, 'transcript_pending' => true)

    # Meta's away message: a copy like that of a person, but one second after the customer.
    phone = { message_type: :outgoing, content: 'From the phone', content_attributes: { 'external_echo' => true } }
    asked = record.messages.create!(**shared, message_type: :incoming, sender: record.contact, content: 'Hello?')
    record.messages.create!(**shared, **phone, created_at: asked.created_at + 1.second)
    read(record, agent)
    expect(response.parsed_body['messages'].last['role']).to eq('notice')
    expect(response.parsed_body).to include('human_replied' => false, 'transcript_pending' => true)

    asked = record.messages.create!(**shared, message_type: :incoming, sender: record.contact, content: 'Anybody?')
    record.messages.create!(**shared, **phone, created_at: asked.created_at + 1.minute)
    read(record, agent)
    expect(response.parsed_body).to include('human_replied' => true, 'transcript_pending' => false)
  end

  it 'says the status and whether an unanswered voice note is still being transcribed' do
    agent = provision_agent(email: 'assist.voice@demo.local', sub: 'sub-assist-voice')
    record = conversation(assignee: agent)
    record.messages.create!(account: workspace, inbox: inbox, message_type: :incoming, sender: record.contact, content: 'Hi')
    allow(Omni::VoiceTranscription).to receive(:pending?).and_return(true)

    read(record, agent)
    expect(response.parsed_body).to include('status' => 'open', 'transcript_pending' => true)

    record.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: agent, content: 'Hello!')
    read(record, agent)
    expect(response.parsed_body).to include('transcript_pending' => false)
  end

  it 'says whether the AI may still act' do
    agent = provision_agent(email: 'assist.holds@demo.local', sub: 'sub-assist-holds')
    record = conversation(assignee: agent)
    allow(Omni::AiChannelRuntime).to receive(:available_to_ai?).and_return(false)
    read(record, agent)
    expect(response.parsed_body).to include('ai_available' => false)

    allow(Omni::AiChannelRuntime).to receive(:available_to_ai?).and_return(true)
    read(record, agent)
    expect(response.parsed_body).to include('ai_available' => true)
  end

  it "answers Omni::ConversationOwner.may_act? for the event that started the flow's run" do
    agent = provision_agent(email: 'assist.flow@demo.local', sub: 'sub-assist-flow')
    record = conversation(assignee: agent)
    record.update!(status: :resolved)
    read(record, agent)
    expect(response.parsed_body).to include('flow_may_act' => false)

    read(record, agent, system_event: 'conversation_resolved')
    expect(response.parsed_body).to include('flow_may_act' => true)
  end

  it 'says when a human agent already replied, and when the user is not the assignee' do
    agent = provision_agent(email: 'assist.agent2@demo.local', sub: 'sub-assist-agent2')
    other = provision_agent(email: 'assist.agent3@demo.local', sub: 'sub-assist-agent3')
    record = conversation(assignee: other)
    record.messages.create!(account: workspace, inbox: inbox, message_type: :incoming, sender: record.contact, content: 'Hi')
    record.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: other, content: 'Hello!')

    read(record, other)
    expect(response.parsed_body).to include('is_assignee' => true, 'human_replied' => true)
    expect(response.parsed_body['messages'].pluck('role')).to eq(%w[customer agent])

    read(record, agent)
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['is_assignee']).to be(false)
    # Only the assignee gets a suggestion, so nobody else is sent the transcript.
    expect(response.parsed_body['messages']).to eq([])
  end

  it 'sees conversations with the role the inbox uses: the membership role' do
    agent = provision_agent(email: 'assist.agent6@demo.local', sub: 'sub-assist-agent6')
    colleague = provision_agent(email: 'assist.agent7@demo.local', sub: 'sub-assist-agent7')
    record = conversation(assignee: colleague)
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)
    read(record, agent)
    expect(response).to have_http_status(:not_found)

    # An admin membership, whatever the identity provider's last token said.
    Omni::WorkspaceMembership.find_by!(account: workspace, user: agent).update!(role: 'admin')
    expect(Omni::OidcIdentity.find_by!(user: agent).omni_role).to eq('agent')
    read(record, agent)
    expect(response).to have_http_status(:ok)
  end

  it 'is 404 for another workspace, a non-member, and a conversation the user cannot see' do
    agent = provision_agent(email: 'assist.agent4@demo.local', sub: 'sub-assist-agent4')
    record = conversation(assignee: agent)

    read(record, agent, account_id: other_workspace.id)
    expect(response).to have_http_status(:not_found)

    stranger = User.create!(name: 'Stranger', email: 'assist.stranger@demo.local', password: 'Password1!x')
    read(record, stranger)
    expect(response).to have_http_status(:not_found)

    InboxMember.where(user: agent).destroy_all
    record.update!(assignee: nil)
    read(record, agent)
    expect(response).to have_http_status(:not_found)
  end

  it 'refuses a token not issued by omni-ai' do
    agent = provision_agent(email: 'assist.agent5@demo.local', sub: 'sub-assist-agent5')
    record = conversation(assignee: agent)
    get "/api/omni/internal/v1/assist/conversations/#{record.id}", params: { user_id: agent.id },
                                                                   headers: service_headers(workspace.id, issuer: 'omni-core')
    expect(response).to have_http_status(:unauthorized)
  end
end
