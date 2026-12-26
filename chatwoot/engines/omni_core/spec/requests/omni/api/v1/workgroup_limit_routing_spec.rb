# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Review 2026-12-26, B16: with "Filter by assigned workgroup" on, a supervisor could point another
# team's routing rule or conversation at their own workgroup and read it.
RSpec.describe 'Omni API v1 — routing with the workgroup limit on', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Limit Demo') }
  let!(:inbox) { channel!('sales') }
  let!(:other_inbox) { channel!('complaints') }
  let!(:supervisor) { provision!('supervisor') }
  let!(:admin) { provision!('admin') }
  let!(:sales) { workgroup!('Sales', [supervisor[:user].id], [inbox.id]) }
  let!(:complaints) { workgroup!('Complaints', [], [other_inbox.id]) }
  let(:rule) { complaints.routing_rules.first }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before { limit!(true) }

  def limit!(value)
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: value)
  end

  def channel!(tag)
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: "Web #{tag}", tag: tag }).inbox
  end

  def provision!(role)
    token = OmniJwtTestHelper.build_token('sub' => "sub-limit-#{role}", 'email' => "limit.#{role}@demo.local",
                                          'name' => role, 'omni_roles' => ["omni_#{role}"])
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    { user: User.find_by!(email: "limit.#{role}@demo.local"), headers: headers }
  end

  def workgroup!(name, member_ids, inbox_ids)
    Omni::WorkgroupManager.new(account: workspace)
                          .create!(attrs: { name: name, priority: 2, member_ids: member_ids, inbox_ids: inbox_ids })
  end

  def conversation!(in_inbox)
    contact = Contact.create!(account: workspace, name: 'Demo Customer')
    contact_inbox = ContactInbox.create!(contact: contact, inbox: in_inbox, source_id: SecureRandom.uuid)
    Conversation.create!(account: workspace, inbox: in_inbox, contact: contact, contact_inbox: contact_inbox)
  end

  def call(verb, path, params = {}, who: supervisor)
    public_send(verb, "/api/omni/v1/#{path}", params: params, headers: who[:headers], as: :json)
    response
  end

  it 'shows a limited supervisor the rules of their own workgroups only' do
    get '/api/omni/v1/routing-rules', headers: supervisor[:headers]
    expect(response.parsed_body['rules'].pluck('workgroup_id')).to eq([sales.id])

    get '/api/omni/v1/routing-rules', headers: admin[:headers]
    expect(response.parsed_body['rules'].pluck('workgroup_id')).to contain_exactly(sales.id, complaints.id)
  end

  it 'lets only an Admin create, change or delete a routing rule' do
    new_rule = { inbox_id: other_inbox.id, workgroup_id: sales.id, position: -1 }

    expect(call(:post, 'routing-rules', new_rule)).to have_http_status(:forbidden)
    expect(call(:patch, "routing-rules/#{rule.id}", { workgroup_id: sales.id })).to have_http_status(:forbidden)
    expect(call(:patch, "routing-rules/#{sales.routing_rules.first.id}", { position: -1 })).to have_http_status(:forbidden)
    expect(call(:delete, "routing-rules/#{rule.id}")).to have_http_status(:forbidden)
    expect(rule.reload.workgroup_id).to eq(complaints.id)
    expect(sales.routing_rules.pluck(:inbox_id)).to eq([inbox.id])

    expect(call(:patch, "routing-rules/#{rule.id}", { enabled: false }, who: admin)).to have_http_status(:ok)
    limit!(false)
    expect(call(:patch, "routing-rules/#{rule.id}", { enabled: true })).to have_http_status(:ok)
  end

  it 'lets only an Admin choose the channels of a workgroup' do
    expect(call(:post, 'workgroups', { name: 'Mine', priority: 1, member_ids: [supervisor[:user].id],
                                       inbox_ids: [other_inbox.id] })).to have_http_status(:forbidden)
    expect(Omni::Workgroup.for_account(workspace.id).pluck(:name)).to contain_exactly('Sales', 'Complaints')
    expect(call(:patch, "workgroups/#{sales.id}", { inbox_ids: [inbox.id, other_inbox.id] })).to have_http_status(:forbidden)
    expect(call(:patch, "workgroups/#{sales.id}", { inbox_ids: [] })).to have_http_status(:forbidden)
    expect(sales.routing_rules.pluck(:inbox_id)).to eq([inbox.id])

    expect(call(:patch, "workgroups/#{sales.id}", { inbox_ids: [inbox.id, other_inbox.id] }, who: admin)).to have_http_status(:ok)
  end

  # The form always sends the channels, also when only the name changed.
  it 'still saves a workgroup whose channels stay the same, and leaves its rules alone' do
    sales.routing_rules.first.update!(position: 7)

    expect(call(:patch, "workgroups/#{sales.id}", { name: 'Sales Desk', inbox_ids: [inbox.id] })).to have_http_status(:ok)
    expect(sales.reload.name).to eq('Sales Desk')
    expect(sales.routing_rules.first.position).to eq(7)
    expect(call(:post, 'workgroups', { name: 'Second Desk', priority: 1, inbox_ids: [] })).to have_http_status(:created)
  end

  it 'dispatches only the conversations and workgroups the supervisor may see, and writes it to the audit log' do
    theirs = conversation!(other_inbox)
    Omni::QueueEntry.where(conversation_id: theirs.id).delete_all
    mine = conversation!(inbox)
    Omni::QueueEntry.where(conversation_id: mine.id).delete_all

    expect(call(:post, 'routing/dispatch', { conversation_id: theirs.id, workgroup_id: sales.id })).to have_http_status(:not_found)
    expect(call(:post, 'routing/dispatch', { conversation_id: mine.id, workgroup_id: complaints.id })).to have_http_status(:not_found)
    expect(call(:post, 'routing/dispatch', { workgroup_id: complaints.id })).to have_http_status(:not_found)
    expect(theirs.reload.team_id).to eq(complaints.chatwoot_team_id)
    expect(Omni::AuditLog.where(action: 'inbox.conversation_transferred')).to be_empty

    expect(call(:post, 'routing/dispatch', { conversation_id: mine.id, workgroup_id: sales.id })).to have_http_status(:ok)
    expect(Omni::AuditLog.find_by!(action: 'inbox.conversation_transferred'))
      .to have_attributes(account_id: workspace.id, actor_user_id: supervisor[:user].id, target_id: mine.id.to_s,
                          metadata: { 'workgroup_id' => sales.id })
  end

  it 'writes no audit row when the conversation already waits in its queue' do
    mine = conversation!(inbox)
    expect(Omni::QueueEntry.active.where(conversation_id: mine.id)).to exist

    expect(call(:post, 'routing/dispatch', { conversation_id: mine.id, workgroup_id: sales.id })).to have_http_status(:ok)
    expect(Omni::AuditLog.where(action: 'inbox.conversation_transferred')).to be_empty
  end

  it 'drains only the visible queues when no workgroup is named' do
    drained = []
    allow_any_instance_of(Omni::RoutingEngine).to receive(:drain_workgroup!) do |_engine, group|
      drained << group.id
      0
    end

    call(:post, 'routing/dispatch')
    expect(drained).to eq([sales.id])

    drained.clear
    call(:post, 'routing/dispatch', {}, who: admin)
    expect(drained).to contain_exactly(sales.id, complaints.id)
  end
end
