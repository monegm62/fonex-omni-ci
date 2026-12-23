# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 - a conversation\'s flow runs', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Runs Demo') }
  let(:run_id) { '6f1a2c10-0000-4000-8000-000000000001' }

  around do |example|
    keys = %w[OMNI_DEFAULT_WORKSPACE_ID OMNI_FLOWS_URL OMNI_FLOWS_SERVICE_TOKEN_SECRET]
    previous = keys.index_with { |key| ENV.fetch(key, nil) }
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    ENV['OMNI_FLOWS_URL'] = 'http://omni-flows.test'
    ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] ||= SecureRandom.hex(32)
    example.run
  ensure
    previous.each { |key, value| ENV[key] = value }
  end

  def provision_user(role:, email:, sub:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => 'Demo', 'omni_roles' => ["omni_#{role}"])
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Acme Runs', tag: 'acme_runs' })
  end

  def conversation_for(assignee)
    contact = Contact.create!(account: workspace, name: 'Sam', email: "#{SecureRandom.hex(4)}@example.test")
    contact_inbox = ContactInbox.create!(contact: contact, inbox: web_channel.inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: web_channel.inbox, contact: contact,
                         contact_inbox: contact_inbox, assignee: assignee)
  end

  let(:agent) { provision_user(role: 'agent', email: 'runs.agent@demo.local', sub: 'sub-runs-agent') }
  let(:headers) { agent.last }
  let(:conversation) do
    InboxMember.create!(inbox: web_channel.inbox, user: agent.first)
    conversation_for(agent.first)
  end

  def flows_url(path)
    %r{\Ahttp://omni-flows\.test/internal/v1/conversations/#{conversation.id}/#{path}\?}
  end

  it 'adds the runs to the flows audit, and null when omni-flows does not answer' do
    stub = stub_request(:get, flows_url('runs'))
           .with(query: { account_id: workspace.id.to_s })
           .to_return(status: 200, body: { items: [{ id: run_id, status: 'completed' }] }.to_json)

    get "/api/omni/v1/inbox/conversations/#{conversation.id}/flows-audit", headers: headers
    expect(response.parsed_body['runs']).to eq([{ 'id' => run_id, 'status' => 'completed' }])
    expect(stub).to have_been_requested

    stub_request(:get, flows_url('runs')).to_timeout
    get "/api/omni/v1/inbox/conversations/#{conversation.id}/flows-audit", headers: headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to include('runs' => nil)
  end

  it 'gives one run with its steps to someone who may see the conversation' do
    stub_request(:get, flows_url("runs/#{run_id}"))
      .with(query: { account_id: workspace.id.to_s, steps_page: '2' })
      .to_return(status: 200, body: { id: run_id, steps: [] }.to_json)

    get "/api/omni/v1/inbox/conversations/#{conversation.id}/flow-runs/#{run_id}", params: { steps_page: 2 }, headers: headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to eq('id' => run_id, 'steps' => [])
  end

  it 'answers 404 for a run of another conversation and 502 when omni-flows fails' do
    stub_request(:get, flows_url("runs/#{run_id}")).to_return(status: 404)
    get "/api/omni/v1/inbox/conversations/#{conversation.id}/flow-runs/#{run_id}", headers: headers
    expect(response).to have_http_status(:not_found)

    stub_request(:get, flows_url("runs/#{run_id}")).to_return(status: 500)
    get "/api/omni/v1/inbox/conversations/#{conversation.id}/flow-runs/#{run_id}", headers: headers
    expect(response).to have_http_status(:bad_gateway)
  end

  it 'asks omni-flows nothing for a bad run id or a conversation the agent cannot see' do
    get "/api/omni/v1/inbox/conversations/#{conversation.id}/flow-runs/17", headers: headers
    expect(response).to have_http_status(:not_found)

    other = provision_user(role: 'agent', email: 'runs.other@demo.local', sub: 'sub-runs-other').last
    get "/api/omni/v1/inbox/conversations/#{conversation.id}/flow-runs/#{run_id}", headers: other
    expect(response.status).to be_in([403, 404])
    expect(a_request(:get, /omni-flows\.test/)).not_to have_been_made
  end
end
