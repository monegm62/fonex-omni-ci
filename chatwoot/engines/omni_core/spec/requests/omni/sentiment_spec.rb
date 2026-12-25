# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe 'Omni Q3 customer sentiment', type: :request do
  include ActiveJob::TestHelper

  let!(:workspace) { Account.create!(name: 'Acme Sentiment') }
  let!(:other_workspace) { Account.create!(name: 'Other Sentiment') }
  let(:secret) { 'internal-sentiment-spec-secret' }
  let!(:setting) { Omni::WorkspaceSetting.create!(account: workspace, customer_sentiment_enabled: true) }
  let!(:inbox) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Sentiment Web', tag: 'sent_web' }).inbox
  end
  let!(:contact) { Contact.create!(account: workspace, name: 'Test Customer') }
  let!(:contact_inbox) { ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8)) }
  let!(:conversation) { Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox) }

  let!(:agent_headers) { headers_for(sub: 'sub-sent-agent', email: 'agent@demo.test', role: 'agent', acct: workspace.id) }
  let!(:collab_headers) { headers_for(sub: 'sub-sent-collab', email: 'collab@demo.test', role: 'collaborator', acct: workspace.id) }
  let!(:other_headers) { headers_for(sub: 'sub-sent-other', email: 'other@demo.test', role: 'admin', acct: other_workspace.id) }

  around do |example|
    clear_enqueued_jobs
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_AI_ENABLED: 'false') { example.run }
  end

  def headers_for(sub:, email:, role:, acct:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => role.capitalize, 'omni_roles' => ["omni_#{role}"])
    headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => acct.to_s }
    with_modified_env(OMNI_DEFAULT_WORKSPACE_ID: acct.to_s) do
      get '/api/omni/v1/me', headers: headers
    end
    expect(response).to have_http_status(:ok)
    headers
  end

  def service_headers(account_id = workspace.id)
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: 'omni-ai', audience: 'omni-core',
                                                            account_id: account_id, secret: secret)}" }
  end

  def add_customer_msg(text, conv: conversation)
    conv.messages.create!(account: conv.account, inbox: conv.inbox, message_type: :incoming, sender: conv.contact, content: text)
  end

  def add_member_to_inbox(email, workgroup: nil)
    user = User.find_by!(email: email)
    InboxMember.find_or_create_by!(inbox: inbox, user: user)
    if workgroup
      Omni::WorkgroupMember.find_or_create_by!(workgroup: workgroup, user: user)
      conversation.update!(team_id: workgroup.chatwoot_team_id)
    end
    user
  end

  describe 'scheduling and debounce' do
    it 'enqueues nothing when the switch is Off or the conversation is resolved' do
      setting.update!(customer_sentiment_enabled: false)
      expect { add_customer_msg('Hello there') }.not_to have_enqueued_job(Omni::SentimentRequestJob)

      setting.update!(customer_sentiment_enabled: true)
      conversation.update!(status: :resolved)
      expect { add_customer_msg('Thanks!') }.not_to have_enqueued_job(Omni::SentimentRequestJob)
    end

    it 'runs only once for the newest message in a burst of 5' do
      client = instance_double(Omni::AiServiceClient, analyze_sentiment: { 'status' => 'ready' })
      allow(Omni::AiServiceClient).to receive(:new).and_return(client)

      msgs = Array.new(5) { |i| add_customer_msg("Burst message #{i}") }
      msgs.each { |m| Omni::SentimentRequestJob.perform_now(m.id) }

      expect(client).to have_received(:analyze_sentiment).once.with(
        account_id: workspace.id,
        conversation_id: conversation.id,
        last_customer_message_id: msgs.last.id
      )
    end
  end

  describe 'internal API' do
    it 'rejects missing or cross-workspace tokens and returns only public customer messages' do
      m_in = add_customer_msg('My delivery is late')
      conversation.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing,
                                    private: true, content: 'secret internal note')
      conversation.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing,
                                    private: false, content: 'agent reply text')

      get "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}"
      expect(response).to have_http_status(:unauthorized)

      get "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}", headers: service_headers(other_workspace.id)
      expect(response).to have_http_status(:not_found)

      get "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}", headers: service_headers
      expect(response).to have_http_status(:ok)
      body = response.parsed_body
      expect(body['messages']).to eq([{ 'id' => m_in.id, 'content' => 'My delivery is late' }])
    end

    it 'ignores late older answers and turns invalid evidence IDs into unknown' do
      m1 = add_customer_msg('First message')
      m2 = add_customer_msg('Second message angry!')
      agent_msg = conversation.messages.create!(account: workspace, inbox: inbox, message_type: :outgoing,
                                                private: false, content: 'Hello')

      put "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}",
          params: { last_customer_message_id: m2.id, sentiment: 'negative', evidence_message_ids: [m2.id] },
          headers: service_headers, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['applied']).to be(true)

      # Late answer for m1 must not overwrite m2.
      put "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}",
          params: { last_customer_message_id: m1.id, sentiment: 'positive', evidence_message_ids: [m1.id] },
          headers: service_headers, as: :json
      expect(response.parsed_body['applied']).to be(false)

      rec = Omni::ConversationSentiment.find_by!(account_id: workspace.id, conversation_id: conversation.id)
      expect(rec.ai_sentiment).to eq('negative')
      expect(rec.ai_message_id).to eq(m2.id)

      # Invalid evidence (agent message ID) for newer message m3 must become unknown.
      m3 = add_customer_msg('Third message')
      put "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}",
          params: { last_customer_message_id: m3.id, sentiment: 'positive', evidence_message_ids: [agent_msg.id] },
          headers: service_headers, as: :json
      rec.reload
      expect(rec.ai_sentiment).to eq('unknown')
      expect(rec.evidence_message_ids).to eq([])
    end
  end

  describe 'agent API, permissions, and human correction lifecycle' do
    it 'persists human correction until the next customer message is evaluated, and enforces access rules' do
      agent = add_member_to_inbox('agent@demo.test')
      add_member_to_inbox('collab@demo.test')
      m1 = add_customer_msg('Calm report about a fault')
      conversation.update!(assignee: agent)

      put "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}",
          params: { last_customer_message_id: m1.id, sentiment: 'neutral', evidence_message_ids: [m1.id] },
          headers: service_headers, as: :json

      # Collaborator cannot correct.
      put "/api/omni/v1/inbox/conversations/#{conversation.id}/sentiment",
          params: { sentiment: 'negative' }, headers: collab_headers, as: :json
      expect(response).to have_http_status(:forbidden)

      # Other workspace cannot access.
      put "/api/omni/v1/inbox/conversations/#{conversation.id}/sentiment",
          params: { sentiment: 'negative' }, headers: other_headers, as: :json
      expect(response).to have_http_status(:not_found)

      # Agent corrects sentiment.
      put "/api/omni/v1/inbox/conversations/#{conversation.id}/sentiment",
          params: { sentiment: 'positive' }, headers: agent_headers, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['sentiment']).to include('value' => 'positive', 'source' => 'human')

      # Survives refresh (GET detail and index).
      get "/api/omni/v1/inbox/conversations/#{conversation.id}", headers: agent_headers
      expect(response.parsed_body.dig('conversation', 'sentiment', 'value')).to eq('positive')
      expect(response.parsed_body.dig('conversation', 'sentiment', 'source')).to eq('human')
      expect(response.parsed_body.dig('conversation', 'sentiment', 'evidence', 0, 'id')).to eq(m1.id)

      get '/api/omni/v1/inbox/conversations', headers: agent_headers
      listed = response.parsed_body['conversations'].find { |c| c['id'] == conversation.id }
      expect(listed.dig('sentiment', 'value')).to eq('positive')

      # Ends when a newer customer message is evaluated; human_sentiment remains as accuracy data.
      m2 = add_customer_msg('Actually this is broken again, very upset!')
      put "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}",
          params: { last_customer_message_id: m2.id, sentiment: 'negative', evidence_message_ids: [m2.id] },
          headers: service_headers, as: :json

      rec = Omni::ConversationSentiment.find_by!(account_id: workspace.id, conversation_id: conversation.id)
      expect(rec.effective_value).to eq('negative')
      expect(rec.effective_source).to eq('ai')
      expect(rec.human_sentiment).to eq('positive')
    end

    it 'hides conversations outside a collaborator workgroup and sends content-free cable event to collaborators' do
      team = Team.create!(account: workspace, name: 'WG Sent')
      wg = Omni::Workgroup.create!(account: workspace, name: 'WG Sent', priority: 1, chatwoot_team_id: team.id)
      headers_for(sub: 'sub-sent-admin', email: 'admin@demo.test', role: 'admin', acct: workspace.id)
      add_member_to_inbox('agent@demo.test')
      add_member_to_inbox('collab@demo.test', workgroup: wg)
      m1 = add_customer_msg('Thank you!')

      # Remove conversation from workgroup: collaborator gets 404 on show and sentiment.
      conversation.update!(team_id: nil)
      get "/api/omni/v1/inbox/conversations/#{conversation.id}", headers: collab_headers
      expect(response).to have_http_status(:not_found)

      # Put back in workgroup and trigger live broadcast.
      conversation.update!(team_id: team.id)
      clear_enqueued_jobs
      put "/api/omni/internal/v1/sentiment/conversations/#{conversation.id}",
          params: { last_customer_message_id: m1.id, sentiment: 'positive', evidence_message_ids: [m1.id] },
          headers: service_headers, as: :json

      broadcasts = enqueued_jobs.select { |j| j[:job] == ActionCableBroadcastJob }
      collab_event = broadcasts.find { |j| j[:args][1] == Omni::CollaboratorCable::EVENT }
      expect(collab_event).to be_present
      expect(collab_event[:args][2]).not_to have_key('sentiment')
      expect(collab_event[:args][2]).not_to have_key(:sentiment)

      sentiment_event = broadcasts.find { |j| j[:args][1] == Omni::CustomerSentiment::EVENT }
      expect(sentiment_event).to be_present
      collab_token = User.find_by!(email: 'collab@demo.test').pubsub_token
      admin_token = User.find_by!(email: 'admin@demo.test').pubsub_token
      expect(sentiment_event[:args][0]).not_to include(collab_token)
      # R5: workspace administrators receive live sentiment updates even when not InboxMembers.
      expect(sentiment_event[:args][0]).to include(admin_token)
    end
  end
end
