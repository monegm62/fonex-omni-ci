# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — mentions in private messages and the typing signal', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Mentions') }
  let(:inbox) { create(:inbox, account: workspace) }
  let(:workgroup) do
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Sales', priority: 1, inbox_ids: [inbox.id], member_ids: [agent.id, collaborator.id] }
    )
  end
  let(:people) do
    %w[agent other collaborator far_collaborator supervisor admin].index_with do |key|
      provision_user(role: key.sub('far_', '').sub('other', 'agent'), key: key)
    end
  end
  let(:agent) { people['agent'].first }
  let(:other) { people['other'].first }
  let(:collaborator) { people['collaborator'].first }
  let(:supervisor) { people['supervisor'].first }
  let(:conversation) do
    create(:conversation, account: workspace, inbox: inbox, assignee: agent, team_id: workgroup.chatwoot_team_id)
  end
  let(:base) { "/api/omni/v1/inbox/conversations/#{conversation.id}" }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before do
    people.each_value { |user, _| InboxMember.find_or_create_by!(inbox: inbox, user: user) }
    conversation
  end

  def provision_user(role:, key:)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-mention-#{key}", 'email' => "mention.#{key}@demo.local",
      'name' => "Demo #{key.humanize}", 'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: "mention.#{key}@demo.local"), headers]
  end

  def headers_of(key)
    people[key].last
  end

  def limit_to_workgroups!
    Omni::WorkspaceSetting.find_or_create_by!(account_id: workspace.id).update!(filter_by_assigned_workgroup: true)
  end

  def write_note(text, as: 'agent', mode: 'note')
    perform_enqueued_jobs(only: EventDispatcherJob) do
      post "#{base}/messages", params: { mode: mode, content: text }, headers: headers_of(as)
    end
  end

  def markup(user)
    "[@#{user.name}](mention://user/#{user.id}/#{ERB::Util.url_encode(user.name)})"
  end

  def mentioned_ids
    Notification.where(account: workspace, notification_type: 'conversation_mention').pluck(:user_id)
  end

  describe 'who can be mentioned' do
    def offered(as: 'agent')
      get "#{base}/mentionable-members", headers: headers_of(as)
      expect(response).to have_http_status(:ok)
      response.parsed_body['members'].pluck('id')
    end

    it 'offers the people who can open the conversation, never the caller' do
      expect(offered).to contain_exactly(other.id, collaborator.id, supervisor.id, people['admin'].first.id)
      expect(response.parsed_body['members'].first.keys).to contain_exactly('id', 'name', 'initials')
    end

    it 'leaves out people outside the workgroup when the workgroup limit is on' do
      limit_to_workgroups!
      expect(offered).to contain_exactly(collaborator.id, people['admin'].first.id)
    end

    it 'answers 404 to a person who cannot open the conversation' do
      get "#{base}/mentionable-members", headers: headers_of('far_collaborator')
      expect(response).to have_http_status(:not_found)
    end
  end

  describe 'mentioning a person' do
    it 'notifies the person and tells their open tabs, without the note text' do
      allow(ActionCableBroadcastJob).to receive(:perform_later)
      write_note("please check #{markup(collaborator)}")

      expect(response).to have_http_status(:created)
      expect(mentioned_ids).to eq([collaborator.id])
      expect(ActionCableBroadcastJob).to have_received(:perform_later).with(
        [collaborator.pubsub_token], 'omni.mention.created',
        { account_id: workspace.id, mention_id: kind_of(Integer), id: conversation.id,
          conversation_id: conversation.display_id, sender_name: agent.name }
      )
    end

    it 'does not notify a person outside the workgroup when the limit is on' do
      limit_to_workgroups!
      write_note("#{markup(other)} #{markup(collaborator)}")
      expect(mentioned_ids).to eq([collaborator.id])
      expect(conversation.conversation_participants.pluck(:user_id)).to eq([collaborator.id])
    end

    it 'does not notify a Collaborator of another workgroup' do
      write_note(markup(people['far_collaborator'].first))
      expect(mentioned_ids).to eq([])
    end

    it 'shows the name, not the markup, in the conversation list' do
      write_note("ask #{markup(collaborator)} today")
      get '/api/omni/v1/inbox/conversations', params: { scope: 'my_assigned' }, headers: headers_of('agent')
      preview = response.parsed_body['conversations'].sole.dig('last_message', 'content')
      expect(preview).to eq("ask @#{collaborator.name} today")
    end

    it 'does nothing for the same text in a public reply' do
      write_note("hello #{markup(collaborator)}", mode: 'message')
      expect(mentioned_ids).to eq([])
    end
  end

  describe 'my mentions' do
    before { write_note("look #{markup(collaborator)}") }

    it 'lists only my own, newest first, and marks them read' do
      get '/api/omni/v1/mentions', headers: headers_of('collaborator')
      item = response.parsed_body['mentions'].sole
      expect(item).to include('conversation_id' => conversation.id, 'display_id' => conversation.display_id,
                              'sender_name' => agent.name, 'read_at' => nil)
      expect(response.parsed_body['unread_count']).to eq(1)

      get '/api/omni/v1/mentions', headers: headers_of('other')
      expect(response.parsed_body).to include('mentions' => [], 'unread_count' => 0)

      post '/api/omni/v1/mentions/read', params: { id: item['id'] }, headers: headers_of('other')
      expect(Notification.find(item['id']).read_at).to be_nil

      post '/api/omni/v1/mentions/read', params: { id: item['id'] }, headers: headers_of('collaborator')
      expect(response.parsed_body['unread_count']).to eq(0)
      expect(Notification.find(item['id']).read_at).to be_present
    end

    it 'hides a mention in a conversation the person can no longer open' do
      conversation.update!(team_id: nil)
      get '/api/omni/v1/mentions', headers: headers_of('collaborator')
      expect(response.parsed_body).to include('mentions' => [], 'unread_count' => 0)
    end
  end

  describe 'typing signal' do
    before { allow(ActionCableBroadcastJob).to receive(:perform_later) }

    def typing(as:, on: true, mode: 'message')
      post "#{base}/typing", params: { typing: on, mode: mode }, headers: headers_of(as)
    end

    it 'reaches the other people who can open the conversation, never the customer' do
      typing(as: 'agent')
      expect(response).to have_http_status(:no_content)
      expected = [other, collaborator, supervisor, people['admin'].first].map(&:pubsub_token)
      expect(ActionCableBroadcastJob).to have_received(:perform_later).once.with(
        match_array(expected), 'omni.conversation.typing',
        { account_id: workspace.id, id: conversation.id, conversation_id: conversation.display_id,
          user: { id: agent.id, name: agent.name }, typing: true }
      )
    end

    it 'keeps to the workgroup when the limit is on' do
      limit_to_workgroups!
      typing(as: 'agent', on: false)
      expect(ActionCableBroadcastJob).to have_received(:perform_later).with(
        contain_exactly(collaborator.pubsub_token, people['admin'].first.pubsub_token),
        'omni.conversation.typing', hash_including(typing: false)
      )
    end

    it 'is refused to a person who may not write there' do
      typing(as: 'other')
      expect(response).to have_http_status(:forbidden)
      typing(as: 'collaborator')
      expect(response).to have_http_status(:forbidden)
      typing(as: 'collaborator', mode: 'note')
      expect(response).to have_http_status(:no_content)
    end
  end
end
