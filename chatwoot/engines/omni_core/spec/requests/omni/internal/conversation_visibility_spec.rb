# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Security review finding 13: what a limited supervisor may open, asked by omni-ai.
RSpec.describe 'Omni internal API — conversation visibility', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Visibility') }
  let!(:other_workspace) { Account.create!(name: 'Other Visibility') }
  let(:secret) { 'visibility-spec-secret-with-enough-characters' }
  let!(:inbox) { Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Vis API') }
  let!(:supervisor) { member(workspace, 'vis.supervisor@demo.local', 'supervisor') }
  let!(:team) { Team.create!(account: workspace, name: 'vis team') }
  let!(:workgroup) { Omni::Workgroup.create!(account_id: workspace.id, name: 'Vis', chatwoot_team_id: team.id) }
  let!(:inside) { conversation(team: team) }
  let!(:outside) { conversation(team: nil) }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret) { example.run }
  end

  before do
    InboxMember.create!(inbox: inbox, user: supervisor)
    Omni::WorkgroupMember.create!(workgroup: workgroup, user_id: supervisor.id)
  end

  def member(account, email, role)
    user = User.create!(name: 'Vis User', email: email, password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    AccountUser.create!(account: account, user: user, role: role == 'admin' ? :administrator : :agent)
    Omni::WorkspaceMembership.create!(user_id: user.id, account_id: account.id, role: role)
    Omni::OidcIdentity.create!(user_id: user.id, issuer: 'https://id.demo.local', subject: email, omni_role: role)
    user
  end

  def conversation(team:)
    contact = Contact.create!(account: workspace, name: 'Sara Fake')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: link, team: team)
  end

  def limit!(on)
    Omni::WorkspaceSetting.find_or_create_by!(account_id: workspace.id).update!(filter_by_assigned_workgroup: on)
  end

  def ask(user, ids, account_id: workspace.id, issuer: 'omni-ai')
    token = Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: account_id, secret: secret)
    post '/api/omni/internal/v1/conversation_visibility', params: { user_id: user.id, conversation_ids: ids },
                                                          headers: { 'Authorization' => "Bearer #{token}" }, as: :json
  end

  it 'limits a supervisor to their workgroups when the filter is on' do
    limit!(true)
    ask(supervisor, [inside.id, outside.id])
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to eq('limited' => true, 'visible_ids' => [inside.id])
  end

  it 'limits nobody when the filter is off, and never an admin' do
    limit!(false)
    ask(supervisor, [inside.id, outside.id])
    expect(response.parsed_body['limited']).to be(false)

    limit!(true)
    ask(member(workspace, 'vis.admin@demo.local', 'admin'), [outside.id])
    expect(response.parsed_body['limited']).to be(false)
  end

  it 'refuses another workspace, another service and a bad list' do
    limit!(true)
    ask(supervisor, [inside.id], account_id: other_workspace.id)
    expect(response).to have_http_status(:not_found)
    ask(supervisor, [inside.id], issuer: 'omni-flows')
    expect(response).to have_http_status(:unauthorized)
    ['1', ['1'], (1..1001).to_a].each do |ids|
      ask(supervisor, ids)
      expect(response).to have_http_status(:unprocessable_entity)
    end
  end
end
