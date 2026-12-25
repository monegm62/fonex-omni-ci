# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 7 (wayfinder #18): omni-ai reads a workspace's three On/Off switches,
# read-only, for the workspace named in its service token.
RSpec.describe 'Omni internal API — workspace switches', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Switch Reader') }
  let!(:other_workspace) { Account.create!(name: 'Other Switch Reader') }
  let(:secret) { 'internal-switches-spec-secret' }

  around do |example|
    prev_secret = ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', nil)
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = secret
    example.run
  ensure
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = prev_secret
  end

  def service_headers(account_id, issuer: 'omni-ai', key: secret)
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core',
                                                            account_id: account_id, secret: key)}" }
  end

  it 'answers Off for the three switches and On for Mask card numbers when the workspace never saved settings' do
    get '/api/omni/internal/v1/workspace-switches', headers: service_headers(workspace.id)

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to eq('agent_assist_enabled' => false,
                                       'voice_note_transcription_enabled' => false,
                                       'mask_personal_data_enabled' => false,
                                       'mask_card_numbers_enabled' => true,
                                       'web_search_enabled' => false,
                                       'auto_web_search_enabled' => false,
                                       'customer_sentiment_enabled' => false,
                                       'ai_evaluation_enabled' => false, 'writing_assistant_enabled' => false,
                                       'web_search_allowed_domains' => [])
  end

  it 'answers Mask card numbers on its own, whatever Mask personal data says (wayfinder #28)' do
    Omni::WorkspaceSetting.create!(account_id: workspace.id, mask_personal_data_enabled: true,
                                   mask_card_numbers_enabled: false)
    Omni::WorkspaceSetting.create!(account_id: other_workspace.id, mask_personal_data_enabled: false)

    get '/api/omni/internal/v1/workspace-switches', headers: service_headers(workspace.id)
    expect(response.parsed_body).to include('mask_personal_data_enabled' => true, 'mask_card_numbers_enabled' => false)

    get '/api/omni/internal/v1/workspace-switches', headers: service_headers(other_workspace.id)
    expect(response.parsed_body).to include('mask_personal_data_enabled' => false, 'mask_card_numbers_enabled' => true)
  end

  it 'answers only the token workspace switches' do
    Omni::WorkspaceSetting.create!(account_id: workspace.id, agent_assist_enabled: true,
                                   mask_personal_data_enabled: true)
    Omni::WorkspaceSetting.create!(account_id: other_workspace.id, voice_note_transcription_enabled: true)

    get '/api/omni/internal/v1/workspace-switches', headers: service_headers(workspace.id)
    expect(response.parsed_body).to eq('agent_assist_enabled' => true,
                                       'voice_note_transcription_enabled' => false,
                                       'mask_personal_data_enabled' => true,
                                       'mask_card_numbers_enabled' => true,
                                       'web_search_enabled' => false,
                                       'auto_web_search_enabled' => false,
                                       'customer_sentiment_enabled' => false,
                                       'ai_evaluation_enabled' => false, 'writing_assistant_enabled' => false,
                                       'web_search_allowed_domains' => [])

    get '/api/omni/internal/v1/workspace-switches', headers: service_headers(other_workspace.id)
    expect(response.parsed_body).to eq('agent_assist_enabled' => false,
                                       'voice_note_transcription_enabled' => true,
                                       'mask_personal_data_enabled' => false,
                                       'mask_card_numbers_enabled' => true,
                                       'web_search_enabled' => false,
                                       'auto_web_search_enabled' => false,
                                       'customer_sentiment_enabled' => false,
                                       'ai_evaluation_enabled' => false, 'writing_assistant_enabled' => false,
                                       'web_search_allowed_domains' => [])
  end

  it 'refuses a missing, wrongly signed or wrongly issued token' do
    get '/api/omni/internal/v1/workspace-switches'
    expect(response).to have_http_status(:unauthorized)
    get '/api/omni/internal/v1/workspace-switches', headers: service_headers(workspace.id, key: 'wrong-secret')
    expect(response).to have_http_status(:unauthorized)
    get '/api/omni/internal/v1/workspace-switches', headers: service_headers(workspace.id, issuer: 'omni-core')
    expect(response).to have_http_status(:unauthorized)
  end

  it 'offers no way to write the switches' do
    patch '/api/omni/internal/v1/workspace-switches', params: { agent_assist_enabled: true },
                                                      headers: service_headers(workspace.id), as: :json
    expect(response).not_to have_http_status(:ok)
    expect(Omni::WorkspaceSetting.find_by(account_id: workspace.id)).to be_nil
  end
end
