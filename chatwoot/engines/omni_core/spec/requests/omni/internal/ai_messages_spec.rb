# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 7 S6: omni-ai posts an AI reply into a conversation as the AI Agent's bot.
RSpec.describe 'Omni internal API — AI messages', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme AI Messages') }
  let!(:other_workspace) { Account.create!(name: 'Other AI Messages') }
  let(:secret) { 'ai-messages-spec-secret' }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Msg Webchat', tag: 'ai_msg_web' })
  end
  let(:conversation) do
    contact = Contact.create!(account: workspace, name: 'Salma Fake')
    ci = ContactInbox.create!(contact: contact, inbox: web_channel.inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: web_channel.inbox, contact: contact, contact_inbox: ci)
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_AI_ENABLED: 'false') { example.run }
  end

  def post_message(params, account_id: workspace.id, token: true, path: 'ai_messages')
    headers = {}
    if token
      headers['Authorization'] = "Bearer #{Omni::ServiceToken.issue(issuer: 'omni-ai', audience: 'omni-core',
                                                                    account_id: account_id, secret: secret)}"
    end
    post "/api/omni/internal/v1/#{path}", params: params, headers: headers, as: :json
  end

  let(:valid) do
    { conversation_id: conversation.id, agent_id: 3, agent_name: 'Support', run_id: 'run-7', content: 'Your order ships today.' }
  end

  it 'posts an outgoing bot message as the AI Agent with the run id and an audit row' do
    post_message(valid)

    expect(response).to have_http_status(:created)
    message = Message.find(response.parsed_body.dig('message', 'id'))
    expect(message.outgoing?).to be(true)
    expect(message.private?).to be(false)
    expect(message.content).to eq('Your order ships today.')
    expect(message.sender).to be_a(AgentBot)
    expect(message.sender.name).to eq('AI Agent: Support')
    expect(message.content_attributes['ai_run_id']).to eq('run-7')
    audit = Omni::AuditLog.where(action: 'ai_message.created', account_id: workspace.id).last
    expect(audit.metadata).to include('message_id' => message.id, 'run_id' => 'run-7', 'actor_type' => 'ai_agent')
  end

  it 'stores a retried post of the same run and content once' do
    post_message(valid)
    first_id = response.parsed_body.dig('message', 'id')
    post_message(valid)

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to include('duplicate' => true)
    expect(response.parsed_body.dig('message', 'id')).to eq(first_id)
    expect(conversation.messages.where(sender_type: 'AgentBot').count).to eq(1)

    post_message(valid.merge(content: 'A second answer in the same run.'))
    expect(response).to have_http_status(:created)
    expect(conversation.messages.where(sender_type: 'AgentBot').count).to eq(2)
  end

  it 'posts a note for the team on its own path, even when a person holds the conversation' do
    agent = User.create!(email: 'note.agent@demo.local', name: 'Note Agent', password: "TestPass1!#{SecureRandom.hex(4)}",
                         confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: agent, role: :agent)
    conversation.update!(assignee: agent)
    post_message(valid, path: 'ai_notes')

    expect(response).to have_http_status(:created)
    note = Message.find(response.parsed_body.dig('message', 'id'))
    expect(note.private?).to be(true)
    expect(note.content_attributes['omni_awaiting_approval']).to be(true)
    expect(Omni::AuditLog.where(action: 'ai_message.note_created', account_id: workspace.id)).to exist
  end

  it 'keeps the message text out of the request log' do
    post_message(valid)
    expect(request.filtered_parameters['content']).to eq('[FILTERED]')
  end

  it 'does not keep the message when its audit row cannot be written' do
    allow(Omni::AuditLog).to receive(:record!).and_raise(ActiveRecord::StatementInvalid)
    post_message(valid)
    expect(response).to have_http_status(:internal_server_error)
    expect(conversation.messages.where(sender_type: 'AgentBot')).to be_empty
  end

  it 'refuses no token, another workspace, empty content and missing agent' do
    post_message(valid, token: false)
    expect(response).to have_http_status(:unauthorized)

    post_message(valid, account_id: other_workspace.id)
    expect(response).to have_http_status(:not_found)

    post_message(valid.merge(content: '  '))
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body['error']).to eq('invalid_content')

    post_message(valid.except(:agent_name))
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body['error']).to eq('invalid_agent')
    expect(conversation.messages.where(message_type: :outgoing)).to be_empty
  end

  it 'refuses once a human holds the conversation or it is resolved' do
    agent = User.create!(email: 'msg.agent@demo.local', name: 'Msg Agent', password: "TestPass1!#{SecureRandom.hex(4)}",
                         confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: agent, role: :agent)
    conversation.update!(assignee: agent)
    post_message(valid)
    expect(response).to have_http_status(:conflict)
    expect(response.parsed_body['error']).to eq('human_holds')

    conversation.update!(assignee: nil, status: :resolved)
    post_message(valid)
    expect(response).to have_http_status(:conflict)
    expect(response.parsed_body['error']).to eq('conversation_closed')
  end
end
