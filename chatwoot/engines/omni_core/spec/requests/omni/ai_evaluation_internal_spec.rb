# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe 'Omni Q4 AI evaluation internal feed & switch', type: :request do
  let!(:workspace) { Account.create!(name: 'Eval Workspace') }
  let!(:other_workspace) { Account.create!(name: 'Other Eval Workspace') }
  let(:secret) { 'internal-eval-spec-secret' }
  let!(:inbox) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Eval Web', tag: 'eval_web' }).inbox
  end
  let!(:other_inbox) do
    Omni::ChannelProvisioner.new(account: other_workspace).create!(kind: 'webchat', attrs: { name: 'Other Web', tag: 'other_eval' }).inbox
  end
  let!(:contact) { Contact.create!(account: workspace, name: 'Eval Customer') }
  let!(:contact_inbox) { ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8)) }
  let!(:agent_one) { User.create!(name: 'Agent One', email: 'eval-a1@demo.test', password: 'Password123!') }
  let!(:agent_two) { User.create!(name: 'Agent Two', email: 'eval-a2@demo.test', password: 'Password123!') }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_AI_ENABLED: 'false') { example.run }
  end

  def service_headers(account_id = workspace.id)
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: 'omni-ai', audience: 'omni-core',
                                                            account_id: account_id, secret: secret)}" }
  end

  it 'defaults ai_evaluation_enabled to false in workspace switches' do
    get '/api/omni/internal/v1/workspace-switches', headers: service_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['ai_evaluation_enabled']).to be(false)
  end

  it 'returns resolved text conversations with stable author_id, excludes private notes and other workspaces' do
    now = Time.current
    conv = Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                                status: :resolved, assignee: agent_one, last_activity_at: now - 1.hour)
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :incoming, sender: contact, content: 'Hello there')
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: agent_one, content: 'Welcome! How can I help?')
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing,
                          sender: agent_two, content: 'Internal note', private: true)
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing,
                          sender: nil, content: 'Out of hours notice',
                          content_attributes: { 'omni_kind' => 'out_of_hours' })
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing,
                          sender: nil, content: 'Sent from channel app', content_attributes: { 'external_echo' => true })
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: agent_two, content: 'Following up for you')
    conv.update!(status: :resolved)

    # Unresolved conversation in same workspace must not appear.
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                         status: :open, last_activity_at: now - 30.minutes)

    # Resolved conversation in another workspace must not appear.
    oc = Contact.create!(account: other_workspace, name: 'Other')
    oci = ContactInbox.create!(contact: oc, inbox: other_inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: other_workspace, inbox: other_inbox, contact: oc, contact_inbox: oci,
                         status: :resolved, last_activity_at: now - 30.minutes)

    get '/api/omni/internal/v1/ai_evaluation/conversations',
        params: { from: (now - 2.hours).iso8601, to: (now + 5.minutes).iso8601 },
        headers: service_headers

    expect(response).to have_http_status(:ok)
    items = response.parsed_body['items']
    expect(items.length).to eq(1)
    item = items.first
    expect(item['conversation_id']).to eq(conv.id)
    expect(item['agent_user_ids']).to eq([agent_one.id, agent_two.id])
    expect(item['messages'].map { |m| m['content'] }).to eq(
      ['Hello there', 'Welcome! How can I help?', 'Out of hours notice', 'Sent from channel app', 'Following up for you']
    )
    expect(item['messages'].map { |m| [m['role'], m['author_id']] }).to eq([
                                                                             ['customer', nil],
                                                                             ['agent', agent_one.id],
                                                                             ['assistant', nil],
                                                                             ['agent', nil],
                                                                             ['agent', agent_two.id]
                                                                           ])
    expect(response.body).not_to include('Agent One', 'Agent Two', 'Internal note')
  end

  it 'returns the named conversations of this workspace only, open ones too, with notices apart' do
    conv = Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                                status: :open, last_activity_at: Time.current)
    bot = AgentBot.create!(account: workspace, name: 'Store helper')
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :incoming, sender: contact, content: 'Price?')
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: bot, content: 'It is 250 EGP')
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: nil,
                          content: 'We are closed', content_attributes: { 'omni_kind' => 'out_of_hours' })
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: nil,
                          content: 'Welcome', content_attributes: { 'automation_rule_id' => 5 })
    conv.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing, sender: agent_one,
                          content: 'New season', additional_attributes: { 'campaign_id' => 9 })
    oc = Contact.create!(account: other_workspace, name: 'Other')
    oci = ContactInbox.create!(contact: oc, inbox: other_inbox, source_id: SecureRandom.hex(8))
    foreign = Conversation.create!(account: other_workspace, inbox: other_inbox, contact: oc, contact_inbox: oci,
                                   status: :open)

    get '/api/omni/internal/v1/ai_evaluation/conversations',
        params: { ids: "#{conv.id},#{foreign.id}" }, headers: service_headers

    expect(response).to have_http_status(:ok)
    items = response.parsed_body['items']
    expect(items.map { |item| item['conversation_id'] }).to eq([conv.id])
    expect(items.first['messages'].map { |m| m['role'] }).to eq(%w[customer assistant notice notice notice])
  end
end
