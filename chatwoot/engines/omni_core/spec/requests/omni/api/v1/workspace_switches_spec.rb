# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 7 (wayfinder #18): three per-workspace On/Off switches on Setup >
# Livechat settings. Off by default, readable by any member, written by an
# Admin only, every change audited.
RSpec.describe 'Omni API v1 — workspace On/Off switches on Livechat settings', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Switches') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-sw-#{role}",
      'email' => "sw.#{role}@demo.local",
      'name' => "#{role.capitalize} Switches",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  let(:all_on) do
    { agent_assist_enabled: true, voice_note_transcription_enabled: true, mask_personal_data_enabled: true }
  end

  it 'reads all three switches as Off for a workspace that never saved settings' do
    get '/api/omni/v1/livechat-settings', headers: auth_headers('agent')

    expect(response).to have_http_status(:ok)
    cfg = response.parsed_body['livechat_settings']
    expect(cfg).to include('agent_assist_enabled' => false,
                           'voice_note_transcription_enabled' => false,
                           'mask_personal_data_enabled' => false)
  end

  it 'reads all three switches as Off for a workspace whose settings row predates them' do
    Omni::WorkspaceSetting.create!(account_id: workspace.id)

    get '/api/omni/v1/livechat-settings', headers: auth_headers('supervisor')

    cfg = response.parsed_body['livechat_settings']
    expect(cfg.values_at('agent_assist_enabled', 'voice_note_transcription_enabled',
                         'mask_personal_data_enabled')).to eq([false, false, false])
  end

  it 'reads Mask card numbers as On for a workspace that never saved settings (wayfinder #28)' do
    get '/api/omni/v1/livechat-settings', headers: auth_headers('agent')

    expect(response.parsed_body['livechat_settings']).to include('mask_card_numbers_enabled' => true)
  end

  it 'lets an Admin turn Mask card numbers off and on independently of Mask personal data, audited' do
    patch '/api/omni/v1/livechat-settings', params: { mask_card_numbers_enabled: false },
                                            headers: auth_headers('admin'), as: :json

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['livechat_settings']).to include('mask_personal_data_enabled' => false,
                                                                 'mask_card_numbers_enabled' => false)
    audit = Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.ai_switches_updated').last
    expect(audit.metadata['from']).to include('mask_card_numbers_enabled' => true)
    expect(audit.metadata['to']).to include('mask_card_numbers_enabled' => false, 'mask_personal_data_enabled' => false)

    patch '/api/omni/v1/livechat-settings', params: { mask_personal_data_enabled: true },
                                            headers: auth_headers('admin'), as: :json
    expect(response.parsed_body['livechat_settings']).to include('mask_personal_data_enabled' => true,
                                                                 'mask_card_numbers_enabled' => false)
  end

  it 'refuses a Supervisor who sends Mask card numbers, and keeps it On' do
    patch '/api/omni/v1/livechat-settings', params: { mask_card_numbers_enabled: false },
                                            headers: auth_headers('supervisor'), as: :json

    expect(response).to have_http_status(:forbidden)
    get '/api/omni/v1/livechat-settings', headers: auth_headers('admin')
    expect(response.parsed_body['livechat_settings']['mask_card_numbers_enabled']).to be(true)
  end

  it 'keeps the Writing Assistant Off until an Admin turns it on' do
    patch '/api/omni/v1/livechat-settings', params: { writing_assistant_enabled: true },
                                            headers: auth_headers('supervisor'), as: :json
    expect(response).to have_http_status(:forbidden)

    patch '/api/omni/v1/livechat-settings', params: { writing_assistant_enabled: true },
                                            headers: auth_headers('admin'), as: :json
    expect(response.parsed_body['livechat_settings']).to include('writing_assistant_enabled' => true,
                                                                 'agent_assist_enabled' => false)
  end

  it 'lets an Admin turn the switches on and off, each change audited, and any member reads them' do
    patch '/api/omni/v1/livechat-settings', params: all_on, headers: auth_headers('admin'), as: :json

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['livechat_settings']).to include(all_on.stringify_keys)
    audit = Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.ai_switches_updated').last
    expect(audit).to be_present
    expect(audit.metadata).to include(
      'from' => { 'agent_assist_enabled' => false, 'voice_note_transcription_enabled' => false,
                  'mask_personal_data_enabled' => false, 'mask_card_numbers_enabled' => true,
                  'web_search_enabled' => false, 'auto_web_search_enabled' => false,
                  'customer_sentiment_enabled' => false, 'ai_evaluation_enabled' => false, 'writing_assistant_enabled' => false,
                  'web_search_allowed_domains' => [] },
      'to' => all_on.stringify_keys.merge(
        'mask_card_numbers_enabled' => true,
        'web_search_enabled' => false,
        'auto_web_search_enabled' => false,
        'customer_sentiment_enabled' => false,
        'ai_evaluation_enabled' => false, 'writing_assistant_enabled' => false,
        'web_search_allowed_domains' => []
      )
    )

    get '/api/omni/v1/livechat-settings', headers: auth_headers('agent')
    expect(response.parsed_body['livechat_settings']).to include(all_on.stringify_keys)

    patch '/api/omni/v1/livechat-settings', params: { mask_personal_data_enabled: false },
                                            headers: auth_headers('admin'), as: :json
    expect(response.parsed_body['livechat_settings']).to include('agent_assist_enabled' => true,
                                                                 'mask_personal_data_enabled' => false)
    expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.ai_switches_updated').count).to eq(2)
  end

  it 'refuses a Supervisor or an Agent who sends any switch, and changes nothing' do
    %w[supervisor agent].each do |role|
      patch '/api/omni/v1/livechat-settings',
            params: { agent_disconnect_timeout_sec: 30, agent_assist_enabled: true },
            headers: auth_headers(role), as: :json
      expect(response).to have_http_status(:forbidden)
    end

    get '/api/omni/v1/livechat-settings', headers: auth_headers('admin')
    cfg = response.parsed_body['livechat_settings']
    expect(cfg['agent_assist_enabled']).to be(false)
    expect(cfg['agent_disconnect_timeout_sec']).not_to eq(30)
    expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.ai_switches_updated')).not_to exist
  end

  it 'still lets a Supervisor save the other Livechat settings without touching the switches' do
    patch '/api/omni/v1/livechat-settings', params: { show_metadata: true },
                                            headers: auth_headers('supervisor'), as: :json

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['livechat_settings']).to include('show_metadata' => true, 'agent_assist_enabled' => false)
    expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.ai_switches_updated')).not_to exist
  end

  it 'does not write an audit row for the switches when an Admin saves them unchanged' do
    patch '/api/omni/v1/livechat-settings', params: { agent_assist_enabled: false, show_metadata: true },
                                            headers: auth_headers('admin'), as: :json

    expect(response).to have_http_status(:ok)
    expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.ai_switches_updated')).not_to exist
  end

  it 'manages Q2 web search and Q3 sentiment switches and validates allowed domains' do
    patch '/api/omni/v1/livechat-settings',
          params: { web_search_enabled: true, customer_sentiment_enabled: true,
                    web_search_allowed_domains: ['Example.COM', 'docs.example.org', 'example.com'] },
          headers: auth_headers('admin'), as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['livechat_settings']).to include(
      'web_search_enabled' => true, 'customer_sentiment_enabled' => true,
      'web_search_allowed_domains' => ['example.com', 'docs.example.org']
    )

    patch '/api/omni/v1/livechat-settings',
          params: { web_search_allowed_domains: ['https://bad.example/path'] },
          headers: auth_headers('admin'), as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    patch '/api/omni/v1/livechat-settings',
          params: { web_search_allowed_domains: ['safe.example.com'] },
          headers: auth_headers('supervisor'), as: :json
    expect(response).to have_http_status(:forbidden)
  end
end
