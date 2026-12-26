# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — macros', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Macros') }
  let(:inbox) { create(:inbox, account: workspace) }
  let(:people) do
    %w[agent other collaborator supervisor admin].index_with do |key|
      provision_user(role: key == 'other' ? 'agent' : key, key: key)
    end
  end
  let(:agent) { people['agent'].first }
  let(:other) { people['other'].first }
  let!(:workgroup) do
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Sales', priority: 1, inbox_ids: [inbox.id], member_ids: [agent.id] }
    )
  end
  let(:conversation) { create(:conversation, account: workspace, inbox: inbox, assignee: agent) }
  let!(:label) { Omni::ConversationLabel.create!(account: workspace, title: 'Billing', color: '#000000') }
  let!(:canned) { CannedResponse.create!(account: workspace, short_code: 'hi', content: 'Hello {{contact.name}}') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before { people.each_value { |user, _| InboxMember.find_or_create_by!(inbox: inbox, user: user) } }

  def provision_user(role:, key:)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-macro-#{key}", 'email' => "macro.#{key}@demo.local",
      'name' => "Demo #{key}", 'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: "macro.#{key}@demo.local"), headers]
  end

  def as(key)
    people[key].last
  end

  def make(who, **attrs)
    post '/api/omni/v1/macros',
         params: { name: 'Macro', actions: [{ type: 'note', text: 'checked' }] }.merge(attrs), headers: as(who), as: :json
    response.parsed_body['macro']
  end

  def made(who, **attrs)
    make(who, **attrs).tap { expect(response).to have_http_status(:created), response.body }['id']
  end

  def run(macro_id, who: 'agent', conv: conversation, key: SecureRandom.uuid)
    post "/api/omni/v1/inbox/conversations/#{conv.id}/macros/#{macro_id}/run",
         params: { idempotency_key: key }, headers: as(who), as: :json
    response.parsed_body
  end

  def listed(who, query = '')
    get "/api/omni/v1/macros#{query}", headers: as(who)
    response.parsed_body['macros'].pluck('id')
  end

  def shared_audit(action)
    Omni::AuditLog.where(account_id: workspace.id, action: action).count
  end

  describe 'who may see and change' do
    it 'keeps shared macros for Supervisor and above, private ones for their owner' do
      make('agent', shared: true)
      expect(response).to have_http_status(:forbidden)

      shared = made('supervisor', shared: true)
      mine = made('agent')

      expect(listed('agent')).to contain_exactly(shared, mine)
      expect(listed('other')).to contain_exactly(shared)
      expect(listed('supervisor', '?scope=manage')).to contain_exactly(shared)
      get '/api/omni/v1/macros?scope=manage', headers: as('agent')
      expect(response).to have_http_status(:forbidden)
      get '/api/omni/v1/macros', headers: as('collaborator')
      expect(response).to have_http_status(:forbidden)

      patch "/api/omni/v1/macros/#{shared}", params: { name: 'x' }, headers: as('agent'), as: :json
      expect(response).to have_http_status(:forbidden)
      delete "/api/omni/v1/macros/#{mine}", headers: as('supervisor')
      expect(response).to have_http_status(:not_found)
      run(mine, who: 'other')
      expect(response).to have_http_status(:not_found)
    end

    it 'limits a shared macro to the chosen workgroups' do
      id = made('supervisor', shared: true, workgroup_ids: [workgroup.id])

      expect(listed('agent')).to eq([id])
      expect(listed('other')).to eq([])
      run(id, who: 'other')
      expect(response).to have_http_status(:not_found)
    end

    it 'writes an audit row for shared macros only' do
      id = made('supervisor', shared: true)
      patch "/api/omni/v1/macros/#{id}", params: { name: 'Renamed' }, headers: as('supervisor'), as: :json
      expect(response).to have_http_status(:ok)
      delete "/api/omni/v1/macros/#{id}", headers: as('admin')
      expect(response).to have_http_status(:no_content)
      made('agent')

      expect(%w[macro.created macro.updated macro.deleted].map { |a| shared_audit(a) }).to eq([1, 1, 1])
    end

    it 'never shows or runs a macro of another workspace' do
      elsewhere = Account.create!(name: 'Elsewhere Macros')
      foreign = Omni::Macro.create!(account: elsewhere, name: 'Theirs', shared: true, created_by_id: 1,
                                    actions: [{ 'type' => 'resolve' }])

      expect(listed('admin', '?scope=manage')).to eq([])
      run(foreign.id)
      expect(response).to have_http_status(:not_found)
      mine = made('agent')
      run(mine, conv: create(:conversation, account: elsewhere))
      expect(response).to have_http_status(:not_found)
    end

    it 'refuses bad actions and references that do not exist' do
      [
        [], [{ type: 'delete_everything' }], [{ type: 'note', text: 'a' * 4001 }], [{ type: 'snooze', minutes: 0 }],
        [{ type: 'priority', priority: 'huge' }], [{ type: 'add_labels', labels: ['nope'] }],
        [{ type: 'transfer', target_type: 'workgroup', target_id: 999_999 }], [{ type: 'resolve' }] * 11
      ].each do |actions|
        make('agent', actions: actions)
        expect(response).to have_http_status(:unprocessable_entity), "#{actions.first}: #{response.body}"
      end
    end
  end

  describe 'running' do
    let(:everything) do
      [
        { type: 'reply', canned_response_id: canned.id }, { type: 'note', text: 'done by macro' },
        { type: 'add_labels', labels: [label.slug] }, { type: 'priority', priority: 'high' },
        { type: 'snooze', minutes: 60 }, { type: 'remove_labels', labels: [label.slug] }, { type: 'resolve' }
      ]
    end

    it 'runs every action through the inbox services, with their events and audit' do
      id = made('agent', actions: everything)
      body = run(id)

      expect(response).to have_http_status(:ok), response.body
      expect(body['status']).to eq('completed')
      expect(body['steps'].pluck('status').uniq).to eq(['done'])
      conversation.reload
      expect(conversation).to be_resolved
      expect(conversation.priority).to eq('high')
      expect(conversation.cached_label_list_array).to eq([])
      reply, note = conversation.messages.outgoing.order(:id).to_a
      expect([reply.private, reply.content]).to eq([false, "Hello #{conversation.contact.name.split.map(&:capitalize).join(' ')}"])
      expect([note.private, note.content_attributes['omni_kind']]).to eq([true, 'note'])
      events = Omni::ConversationEvent.for_conversation(workspace.id, conversation.id).map(&:event_type)
      expect(events).to include('label_added', 'priority_changed', 'snoozed', 'label_removed', 'resolved')
      expect(shared_audit('inbox.conversation_resolved')).to eq(1)
      expect(shared_audit('inbox.conversation_priority_changed')).to eq(1)
    end

    it 'does not run twice for one click' do
      id = made('agent')
      key = SecureRandom.uuid
      first = run(id, key: key)
      second = run(id, key: key)

      expect(response).to have_http_status(:ok)
      expect(second).to eq(first)
      expect(conversation.messages.count).to eq(1)

      run(made('agent', name: 'Another'), key: key)
      expect(response).to have_http_status(:conflict)
    end

    it 'refuses the whole macro when the reply window is closed' do
      channel = create(:channel_api, account: workspace, additional_attributes: { 'agent_reply_time_window' => '24' })
      closed = create(:inbox, account: workspace, channel: channel)
      InboxMember.create!(inbox: closed, user: agent)
      conv = create(:conversation, account: workspace, inbox: closed, assignee: agent)
      id = made('agent', actions: [{ type: 'note', text: 'first' }, { type: 'reply', text: 'late' }])

      body = run(id, conv: conv)

      expect(response).to have_http_status(:unprocessable_entity)
      expect(body['reasons']).to eq([{ 'index' => 1, 'type' => 'reply', 'code' => 'window_closed' }])
      expect(conv.messages.count).to eq(0)
    end

    # mi-21: the seven days of the Human Agent mark are for typed replies.
    it 'refuses a macro reply on Messenger a day after the customer wrote, where a typed reply may still go' do
      allow(Facebook::Messenger::Subscriptions).to receive(:subscribe).and_return(true)
      InstallationConfig.where(name: 'ENABLE_MESSENGER_CHANNEL_HUMAN_AGENT').first_or_initialize.update!(value: true)
      GlobalConfig.clear_cache
      messenger = create(:inbox, account: workspace, channel: create(:channel_facebook_page, account: workspace))
      InboxMember.create!(inbox: messenger, user: agent)
      conv = create(:conversation, account: workspace, inbox: messenger, assignee: agent)
      create(:message, message_type: :incoming, account: workspace, inbox: messenger, conversation: conv, created_at: 25.hours.ago)

      body = run(made('agent', actions: [{ type: 'reply', text: 'ready' }]), conv: conv)

      expect(conv.can_reply?).to be(true)
      expect(body['reasons']).to eq([{ 'index' => 0, 'type' => 'reply', 'code' => 'window_closed' }])
    ensure
      InstallationConfig.where(name: 'ENABLE_MESSENGER_CHANNEL_HUMAN_AGENT').delete_all
      GlobalConfig.clear_cache
    end

    it 'refuses a person who does not own the conversation, and steps that follow a transfer away' do
      id = made('agent', actions: [{ type: 'transfer', target_type: 'agent', target_id: other.id }, { type: 'resolve' }])

      body = run(id)
      expect(body['reasons']).to eq([{ 'index' => 1, 'type' => 'resolve', 'code' => 'not_assignee' }])
      expect(conversation.reload.assignee_id).to eq(agent.id)

      body = run(made('other', actions: [{ type: 'resolve' }]), who: 'other')
      expect(body['reasons'].first['code']).to eq('not_assignee')
    end

    it 'stops at a step that fails and says what ran' do
      id = made('agent', actions: [{ type: 'note', text: 'kept' }, { type: 'resolve' }, { type: 'priority', priority: 'low' }])
      allow_any_instance_of(Omni::InboxActionService).to receive(:resolve!)
        .and_raise(Omni::InboxActionService::ValidationError, 'no')

      body = run(id)

      expect(response).to have_http_status(:ok)
      expect(body['status']).to eq('partial')
      expect(body['steps'].pluck('status')).to eq(%w[done failed not_run])
      expect(conversation.messages.count).to eq(1)
      expect(conversation.reload.priority).to be_nil
    end

    it 'shows a macro with a deleted reference as broken and does not run it' do
      id = made('agent', actions: [{ type: 'note', text: 'x' }, { type: 'add_labels', labels: [label.slug] }])
      label.destroy!

      get '/api/omni/v1/macros', headers: as('agent')
      expect(response.parsed_body['macros'].first['broken']).to eq(['label_missing'])
      body = run(id)
      expect(body['reasons']).to eq([{ 'index' => 1, 'type' => 'add_labels', 'code' => 'label_missing' }])
      expect(conversation.messages.count).to eq(0)
    end

    it 'gives the choices an Agent needs to build a macro, without e-mail addresses' do
      get '/api/omni/v1/macros/options', headers: as('agent')

      body = response.parsed_body
      expect(body['agents'].first.keys).to contain_exactly('id', 'name')
      expect(body['agents'].pluck('id')).not_to include(people['collaborator'].first.id)
      expect(body['labels'].pluck('slug')).to eq([label.slug])
      expect(body['workgroups'].pluck('id')).to eq([workgroup.id])
      expect(body['canned_responses'].pluck('id')).to eq([canned.id])
    end
  end
end
