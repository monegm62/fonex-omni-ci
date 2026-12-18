# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 7 S7 (design §2 item 17, docs/questions.md Q-SALES-AI): omni-ai's nightly Sales
# extraction reads the day's resolved conversations here and writes each insight back;
# omni-core stays the only writer of omni.conversation_insights.
RSpec.describe 'Omni internal API — Sales extraction', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Extraction') }
  let!(:other_workspace) { Account.create!(name: 'Other Extraction') }
  let(:secret) { 'extraction-spec-secret' }
  let!(:inbox) { Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Extraction API') }
  let(:day_start) { Time.utc(2026, 12, 17) }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_AI_ENABLED: 'false') { example.run }
  end

  def service_headers(account_id, issuer: 'omni-ai')
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: account_id,
                                                            secret: secret)}" }
  end

  def conversation(account: workspace, box: inbox, status: :resolved, at: day_start + 10.hours)
    contact = Contact.create!(account: account, name: 'Sara Fake')
    ci = ContactInbox.create!(contact: contact, inbox: box, source_id: SecureRandom.hex(8))
    record = Conversation.create!(account: account, inbox: box, contact: contact, contact_inbox: ci)
    record.messages.create!(account: account, inbox: box, message_type: :incoming, sender: contact,
                            content: 'Is the Nova Book 14 in stock?')
    record.messages.create!(account: account, inbox: box, message_type: :outgoing, content: 'Team only', private: true)
    record.update_columns(status: Conversation.statuses[status], last_activity_at: at)
    record
  end

  def read(params = {})
    get '/api/omni/internal/v1/ai_extraction/conversations',
        params: { from: day_start.iso8601, to: (day_start + 1.day).iso8601 }.merge(params),
        headers: service_headers(workspace.id)
  end

  describe 'GET ai_extraction/conversations' do
    it 'lists the resolved conversations of the window with their public messages' do
      resolved = conversation
      conversation(status: :open)
      conversation(at: day_start - 1.hour)
      conversation(account: other_workspace,
                   box: Inbox.create!(account: other_workspace, channel: Channel::Api.create!(account: other_workspace), name: 'O'))

      read

      expect(response).to have_http_status(:ok)
      items = response.parsed_body['items']
      expect(items.pluck('conversation_id')).to eq([resolved.id])
      expect(items.first['last_activity_at']).to eq('2026-12-17T10:00:00Z')
      expect(items.first['messages']).to eq([{ 'role' => 'customer', 'content' => 'Is the Nova Book 14 in stock?' }])
      expect(response.parsed_body['next_after_id']).to be_nil
    end

    it 'pages by conversation id' do
      first = conversation
      second = conversation

      read(limit: 1)
      expect(response.parsed_body['items'].pluck('conversation_id')).to eq([first.id])
      expect(response.parsed_body['next_after_id']).to eq(first.id)

      read(limit: 1, after_id: first.id)
      expect(response.parsed_body['items'].pluck('conversation_id')).to eq([second.id])
      expect(response.parsed_body['next_after_id']).to be_nil
    end

    it 'refuses a token not issued by omni-ai and a bad window' do
      window = { from: day_start.iso8601, to: (day_start + 1.day).iso8601 }
      get '/api/omni/internal/v1/ai_extraction/conversations', params: window, headers: service_headers(workspace.id, issuer: 'omni-core')
      expect(response).to have_http_status(:unauthorized)

      read(from: 'yesterday')
      expect(response).to have_http_status(:unprocessable_entity)
      read(to: (day_start - 1.day).iso8601)
      expect(response).to have_http_status(:unprocessable_entity)
    end
  end

  describe 'PUT conversation_insights/:conversation_id' do
    let(:body) do
      { classification: 'abandoned_order', root_cause: 'price', lead_score: 70, sales_value_cents: 2_899_900, currency: 'EGP' }
    end

    it 'creates the insight once per conversation and updates it on the next night' do
      record = conversation
      put "/api/omni/internal/v1/conversation_insights/#{record.id}", params: body, headers: service_headers(workspace.id), as: :json
      expect(response).to have_http_status(:ok)

      insight = Omni::ConversationInsight.find_by!(account_id: workspace.id, conversation_id: record.id)
      expect(insight).to have_attributes(classification: 'abandoned_order', root_cause: 'price', lead_score: 70,
                                         sales_value_cents: 2_899_900, currency: 'EGP')
      expect(insight.extracted_at).to be_present

      put "/api/omni/internal/v1/conversation_insights/#{record.id}", params: body.merge(classification: 'confirmed_sale', root_cause: nil),
                                                                      headers: service_headers(workspace.id), as: :json
      expect(Omni::ConversationInsight.where(conversation_id: record.id).count).to eq(1)
      expect(insight.reload).to have_attributes(classification: 'confirmed_sale', root_cause: nil)
    end

    it 'returns 404 for another workspace and 422 for invalid values' do
      record = conversation
      put "/api/omni/internal/v1/conversation_insights/#{record.id}", params: body, headers: service_headers(other_workspace.id), as: :json
      expect(response).to have_http_status(:not_found)

      put "/api/omni/internal/v1/conversation_insights/#{record.id}", params: body.merge(lead_score: 150),
                                                                      headers: service_headers(workspace.id), as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['error']).to eq('invalid_insight')
      expect(Omni::ConversationInsight.where(conversation_id: record.id)).to be_empty
    end
  end
end
