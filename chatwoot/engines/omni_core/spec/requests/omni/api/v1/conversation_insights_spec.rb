# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Owner decision (wayfinder #22): staff correct the AI's Sales Insights classification; the
# correction is kept (audit row with from/to) and the nightly run never overwrites it.
RSpec.describe 'Omni API v1 — correcting a conversation insight', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Corrections') }
  let!(:inbox) { Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Corrections API') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role)
    email = "fix.#{role}@demo.local"
    token = OmniJwtTestHelper.build_token('sub' => "sub-fix-#{role}", 'email' => email, 'name' => "#{role.capitalize} Fix",
                                          'omni_roles' => ["omni_#{role}"])
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def conversation(team_id: nil)
    contact = Contact.create!(account: workspace, name: 'Sara Fake')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci, team_id: team_id)
  end

  def insight_for(record)
    Omni::ConversationInsight.create!(account: workspace, conversation: record, classification: 'abandoned_order',
                                      root_cause: 'price', confidence: 0.7, extracted_at: Time.current)
  end

  def correct(record, headers, body)
    patch "/api/omni/v1/conversation-insights/#{record.id}", params: body, headers: headers, as: :json
  end

  it 'lets a supervisor correct it, marks who and when, and audits from and to' do
    supervisor, headers = provision_user('supervisor')
    record = conversation
    insight = insight_for(record)

    correct(record, headers, classification: 'abandoned_order', root_cause: 'delivery_cost')

    expect(response).to have_http_status(:ok)
    expect(insight.reload).to have_attributes(root_cause: 'delivery_cost', corrected_by_id: supervisor.id)
    expect(insight.corrected_at).to be_present
    expect(response.parsed_body['insight']).to include('classification' => 'abandoned_order', 'root_cause' => 'delivery_cost')
    audit = Omni::AuditLog.where(action: 'conversation_insight.corrected', account_id: workspace.id).last
    expect(audit.actor_user_id).to eq(supervisor.id)
    expect(audit.metadata).to include('conversation_id' => record.id,
                                      'from' => { 'classification' => 'abandoned_order', 'root_cause' => 'price' },
                                      'to' => { 'classification' => 'abandoned_order', 'root_cause' => 'delivery_cost' })
  end

  it 'clears the root cause when the outcome is not an abandoned order' do
    _, headers = provision_user('admin')
    record = conversation
    insight = insight_for(record)

    correct(record, headers, classification: 'still_open')

    expect(response).to have_http_status(:ok)
    expect(insight.reload).to have_attributes(classification: 'still_open', root_cause: nil)
  end

  it 'refuses agents, values outside the taxonomy, and conversations without an insight or of another workspace' do
    _, agent_headers = provision_user('agent')
    _, headers = provision_user('supervisor')
    record = conversation
    insight_for(record)

    correct(record, agent_headers, classification: 'confirmed_sale')
    expect(response).to have_http_status(:forbidden)
    correct(record, headers, classification: 'vip_customer')
    expect(response).to have_http_status(:unprocessable_entity)
    correct(record, headers, classification: 'abandoned_order', root_cause: 'other')
    expect(response).to have_http_status(:unprocessable_entity)
    correct(conversation, headers, classification: 'confirmed_sale')
    expect(response).to have_http_status(:not_found)

    other = Account.create!(name: 'Other Corrections')
    box = Inbox.create!(account: other, channel: Channel::Api.create!(account: other), name: 'O')
    contact = Contact.create!(account: other, name: 'Other Fake')
    foreign = Conversation.create!(account: other, inbox: box, contact: contact,
                                   contact_inbox: ContactInbox.create!(contact: contact, inbox: box, source_id: 'x1'))
    correct(foreign, headers, classification: 'confirmed_sale')
    expect(response).to have_http_status(:not_found)
    expect(Omni::AuditLog.where(action: 'conversation_insight.corrected').count).to eq(0)
  end

  it 'keeps a supervisor limited to their workgroups when the workspace filters by workgroup' do
    admin, = provision_user('admin')
    supervisor, headers = provision_user('supervisor')
    mine = Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Mine', priority: 1, member_ids: [supervisor.id] },
                                                                  actor: admin)
    theirs = Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Theirs', priority: 1, member_ids: [] },
                                                                    actor: admin)
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)
    visible = conversation(team_id: mine.chatwoot_team_id)
    hidden = conversation(team_id: theirs.chatwoot_team_id)
    insight_for(visible)
    insight_for(hidden)

    correct(hidden, headers, classification: 'confirmed_sale')
    expect(response).to have_http_status(:not_found)
    correct(visible, headers, classification: 'confirmed_sale')
    expect(response).to have_http_status(:ok)
  end
end
