# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Customer satisfaction survey end to end: the switch, a person resolving, the web chat and e-mail
# answers, and the CSAT report that reads them.
RSpec.describe 'Omni API v1 — customer satisfaction survey', type: :request do
  include ActiveSupport::Testing::TimeHelpers
  include ActiveJob::TestHelper

  let!(:workspace) { Account.create!(name: 'Acme Survey Api') }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Survey Web', tag: 'survey_api' })
  end
  let(:inbox) { web_channel.inbox }
  let(:widget_path) { "/api/omni/v1/widget/#{inbox.channel.website_token}" }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-csat-#{role}", 'email' => "csat.#{role}@demo.local", 'name' => "#{role.capitalize} Csat",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: "csat.#{role}@demo.local"), headers]
  end

  def switch_on!
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(csat_survey_enabled: true)
  end

  def visitor
    post "#{widget_path}/sessions", params: { name: 'Sara Fake' }, as: :json
    { 'Authorization' => "Bearer #{response.parsed_body['session_token']}" }
  end

  # A visitor writes, the agent answers and resolves through the Inbox API.
  def resolved_chat(agent, agent_headers)
    headers = visitor
    post "#{widget_path}/messages", params: { content: 'Where is my order?' }, headers: headers, as: :json
    conversation = Message.find(response.parsed_body.dig('message', 'id')).conversation
    conversation.update!(assignee: agent)
    conversation.messages.create!(account: workspace, inbox: inbox, sender: agent, message_type: :outgoing, content: 'On its way')
    perform_enqueued_jobs(only: Omni::CsatSurveyJob) do
      post "/api/omni/v1/inbox/conversations/#{conversation.id}/resolve", headers: agent_headers, as: :json
    end
    expect(response).to have_http_status(:ok)
    [conversation.reload, headers]
  end

  it 'is an Admin switch, Off by default and audited' do
    _admin, admin_h = provision_user('admin')
    _sup, sup_h = provision_user('supervisor')

    get '/api/omni/v1/livechat-settings', headers: sup_h
    expect(response.parsed_body.dig('livechat_settings', 'csat_survey_enabled')).to be(false)
    patch '/api/omni/v1/livechat-settings', params: { csat_survey_enabled: true }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    patch '/api/omni/v1/livechat-settings', params: { csat_survey_enabled: true }, headers: admin_h, as: :json
    expect(response.parsed_body.dig('livechat_settings', 'csat_survey_enabled')).to be(true)
    audit = Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.csat_survey_updated').sole
    expect(audit.metadata).to eq('from' => false, 'to' => true)
  end

  it 'sends nothing after a resolve while the switch is Off' do
    agent, agent_h = provision_user('agent')
    InboxMember.create!(inbox: inbox, user: agent)

    resolved_chat(agent, agent_h)

    expect(Message.input_csat.where(account_id: workspace.id)).to be_empty
  end

  it 'lets the visitor rate the chat, shows it to the agent and counts it in the CSAT report' do
    switch_on!
    agent, agent_h = provision_user('agent')
    _admin, admin_h = provision_user('admin')
    InboxMember.create!(inbox: inbox, user: agent)
    conversation, visitor_h = resolved_chat(agent, agent_h)

    get "#{widget_path}/messages", headers: visitor_h
    survey = response.parsed_body['messages'].find { |m| m['content_type'] == 'input_csat' }
    expect(survey['csat']).to eq('open' => true, 'rating' => nil, 'comment' => nil, 'agent' => false)

    other_h = visitor
    post "#{widget_path}/csat/#{survey['id']}", params: { rating: 'not_satisfied' }, headers: other_h, as: :json
    expect(response).to have_http_status(:not_found)
    post "#{widget_path}/csat/#{survey['id']}", params: { rating: 'great' }, headers: visitor_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    post "#{widget_path}/csat/#{survey['id']}", params: { rating: 'not_satisfied' }, headers: visitor_h, as: :json
    post "#{widget_path}/csat/#{survey['id']}", params: { rating: 'not_satisfied', comment: 'Slow' }, headers: visitor_h, as: :json
    expect(response.parsed_body.dig('message', 'csat')).to include('rating' => 'not_satisfied', 'comment' => 'Slow')

    expect(conversation.reload).to be_resolved
    get "/api/omni/v1/inbox/conversations/#{conversation.id}", headers: agent_h
    expect(response.parsed_body.dig('conversation', 'csat')).to eq('rating' => 'not_satisfied', 'comment' => 'Slow')
    expect(response.parsed_body['events'].pluck('event_type')).to include('csat_rated')

    get '/api/omni/v1/reports/csat', headers: admin_h
    body = response.parsed_body
    expect(body['kpis']).to include('surveys_sent' => 1, 'total_responses' => 1, 'response_rate_pct' => 100.0)
    expect(body.to_json).to include('Slow', agent.name)

    travel_to(25.hours.from_now) do
      post "#{widget_path}/csat/#{survey['id']}", params: { rating: 'satisfied' }, headers: visitor_h, as: :json
    end
    expect(CsatSurveyResponse.where(account_id: workspace.id).pluck(:rating)).to eq([1])
  end

  describe 'talk to an agent' do
    let(:agent_and_headers) { provision_user('agent') }
    let(:chat) do
      switch_on!
      InboxMember.create!(inbox: inbox, user: agent_and_headers.first)
      resolved_chat(*agent_and_headers)
    end
    let(:survey) { Message.input_csat.find_by!(conversation_id: chat.first.id) }
    let(:csat_path) { "#{widget_path}/csat/#{survey.id}" }

    def ask_switch_on!
      chat
      Omni::WorkspaceSetting.find_by!(account: workspace).update!(csat_agent_request_enabled: true)
    end

    it 'is an Admin switch, Off by default and audited' do
      _admin, admin_h = provision_user('admin')
      _sup, sup_h = provision_user('supervisor')
      patch '/api/omni/v1/livechat-settings', params: { csat_agent_request_enabled: true }, headers: sup_h, as: :json
      expect(response).to have_http_status(:forbidden)
      get '/api/omni/v1/livechat-settings', headers: admin_h
      expect(response.parsed_body.dig('livechat_settings', 'csat_agent_request_enabled')).to be(false)

      patch '/api/omni/v1/livechat-settings', params: { csat_agent_request_enabled: true }, headers: admin_h, as: :json

      expect(response.parsed_body.dig('livechat_settings', 'csat_agent_request_enabled')).to be(true)
      audit = Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.csat_agent_request_updated').sole
      expect(audit.metadata).to eq('from' => false, 'to' => true)
    end

    it 'opens the same web chat again after Not satisfied only' do
      ask_switch_on!
      conversation, visitor_h = chat
      post "#{csat_path}/agent", headers: visitor_h, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      post csat_path, params: { rating: 'satisfied' }, headers: visitor_h, as: :json
      expect(response.parsed_body.dig('message', 'csat', 'agent')).to be(false)
      post csat_path, params: { rating: 'not_satisfied' }, headers: visitor_h, as: :json
      expect(response.parsed_body.dig('message', 'csat', 'agent')).to be(true)
      post "#{csat_path}/agent", headers: visitor, as: :json
      expect(response).to have_http_status(:not_found)

      post "#{csat_path}/agent", headers: visitor_h, as: :json

      expect(response).to have_http_status(:ok)
      messages = response.parsed_body['messages']
      expect(messages.last).to include('content' => 'Talk to a person', 'message_type' => 'incoming')
      expect(messages.find { |m| m['id'] == survey.id }['csat']).to include('agent' => false)
      expect(messages.pluck('content')).to include('Where is my order?', 'On its way')
      expect(conversation.reload).to be_open
    end

    it 'offers nothing while the switch is Off' do
      _conversation, visitor_h = chat
      post csat_path, params: { rating: 'not_satisfied' }, headers: visitor_h, as: :json
      expect(response.parsed_body.dig('message', 'csat', 'agent')).to be(false)
      post "#{csat_path}/agent", headers: visitor_h, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      expect(chat.first.reload).to be_resolved
    end

    it 'is a button on the e-mail page; only its press opens the conversation' do
      ask_switch_on!
      token = Omni::Csat.token(survey)
      post '/api/omni/v1/csat-survey', params: { token: token, choice: 'not_satisfied' }
      expect(response.body).to include('Talk to a person', 'name="agent"')
      get '/api/omni/v1/csat-survey', params: { token: token, choice: 'not_satisfied', agent: '1' }
      expect(chat.first.reload).to be_resolved

      post '/api/omni/v1/csat-survey', params: { token: token, choice: 'not_satisfied', agent: '1' }

      expect(response.body).to include('Transferring your conversation to a support specialist.')
      expect(response.body).not_to include('name="agent"')
      expect(chat.first.reload).to be_open
    end
  end

  it "keeps Chatwoot's own public answer endpoint closed for this survey" do
    switch_on!
    agent, agent_h = provision_user('agent')
    InboxMember.create!(inbox: inbox, user: agent)
    conversation, = resolved_chat(agent, agent_h)

    put "/public/api/v1/csat_survey/#{conversation.uuid}",
        params: { message: { submitted_values: { csat_survey_response: { rating: 3 } } } }, as: :json

    expect(response).to have_http_status(:unprocessable_entity)
    expect(CsatSurveyResponse.where(account_id: workspace.id)).to be_empty
  end

  describe 'the public e-mail page' do
    let(:survey) do
      switch_on!
      agent, agent_h = provision_user('agent')
      InboxMember.create!(inbox: inbox, user: agent)
      resolved_chat(agent, agent_h)
      Message.input_csat.where(account_id: workspace.id).sole
    end
    let(:token) { Omni::Csat.token(survey) }

    def responses
      CsatSurveyResponse.where(account_id: workspace.id)
    end

    it 'records nothing when a link is only opened, then records the confirmed click and one comment' do
      get '/api/omni/v1/csat-survey', params: { token: token, choice: 'not_satisfied' }
      expect(response).to have_http_status(:ok)
      expect(response.media_type).to eq('text/html')
      expect(response.body).to include('Rate your conversation', '😡 Not satisfied')
      expect(response.body).not_to include('Sara', 'On its way')
      expect(responses).to be_empty

      post '/api/omni/v1/csat-survey', params: { token: token, choice: 'not_satisfied' }
      expect(response.body).to include('Thank you for submitting the rating', '<textarea')
      post '/api/omni/v1/csat-survey', params: { token: token, choice: 'not_satisfied', comment: '<b>late</b>' }
      expect(response.body).not_to include('<textarea', '<b>late')
      expect(responses.pluck(:rating, :feedback_message)).to eq([[1, '<b>late</b>']])
    end

    it 'speaks Arabic to an Arabic customer' do
      survey.update!(additional_attributes: survey.additional_attributes.merge('omni_csat_locale' => 'ar'))

      get '/api/omni/v1/csat-survey', params: { token: token }

      expect(response.body).to include('dir="rtl"', 'قيم محادثتك', '😍 راضي')
    end

    it 'refuses a made-up, changed or expired link' do
      ['', 'nonsense', "#{token}x", survey.id.to_s].each do |bad|
        post '/api/omni/v1/csat-survey', params: { token: bad, choice: 'satisfied' }
        expect(response).to have_http_status(:not_found)
      end
      good = token
      travel_to(25.hours.from_now) { post '/api/omni/v1/csat-survey', params: { token: good, choice: 'satisfied' } }
      expect(response).to have_http_status(:not_found)
      expect(responses).to be_empty
    end

    it 'is rate limited by address' do
      throttle = Rack::Attack.throttles.fetch('omni/csat/ip')
      expect(throttle.limit.call(nil)).to eq(30)
      expect(Omni::RackAttack::CSAT_PATTERN).to match('/api/omni/v1/csat-survey')
      expect(Omni::RackAttack::CSAT_PATTERN).to match('/api/omni/v1/widget/abc/csat/9')
      expect(Omni::RackAttack::CSAT_PATTERN).to match('/api/omni/v1/widget/abc/csat/9/agent')
    end
  end
end
