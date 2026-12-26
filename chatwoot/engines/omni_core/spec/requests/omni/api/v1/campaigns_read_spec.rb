# frozen_string_literal: true

require 'benchmark'
require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign read endpoints (S3.2)', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Camp Read WS A') }
  let!(:workspace_b) { Account.create!(name: 'Camp Read WS B') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  def provision_user(workspace:, role:, email:, sub:)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    user = User.find_or_create_by!(email: email) do |u|
      u.name = "#{role.capitalize} Demo"
      u.password = 'Password123!'
      u.display_name = "#{role.capitalize} Demo"
    end
    Omni::OidcIdentity.find_or_create_by!(issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: sub) do |id|
      id.user = user
      id.omni_role = role
      id.last_synced_at = Time.current
    end
    AccountUser.find_or_create_by!(account: workspace, user: user) { |au| au.role = role == 'admin' ? :administrator : :agent }
    Omni::WorkspaceMembership.find_or_create_by!(account: workspace, user: user) { |m| m.role = role }
    [user, { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }]
  end

  def create_wa_channel(account, phone:, pn_id:, tag:)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'secret-tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-r', 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  it 'enforces admin RBAC and workspace isolation across index, show, and recipients' do
    _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'rd.ag@demo.local', sub: 'sub-rd-ag')
    admin_a, admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'rd.a@demo.local', sub: 'sub-rd-a')
    _admin_b, admin_b_h = provision_user(workspace: workspace_b, role: 'admin', email: 'rd.b@demo.local', sub: 'sub-rd-b')
    cfg = create_wa_channel(workspace_a, phone: '+201200005201', pn_id: 'pn-rd-1', tag: 'rd_1')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin_a, name: 'WS A Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )

    ['/api/omni/v1/campaigns', "/api/omni/v1/campaigns/#{camp.id}", "/api/omni/v1/campaigns/#{camp.id}/recipients"].each do |path|
      get path, headers: agent_h
      expect(response).to have_http_status(:forbidden), path
    end

    ["/api/omni/v1/campaigns/#{camp.id}", "/api/omni/v1/campaigns/#{camp.id}/recipients"].each do |path|
      get path, headers: admin_b_h
      expect(response).to have_http_status(:not_found), path
    end

    get '/api/omni/v1/campaigns', headers: admin_b_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['data']).to eq([])

    get '/api/omni/v1/campaigns', headers: admin_a_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['data'].size).to eq(1)
  end

  it 'returns paginated campaigns, detail with top failure reasons, and masked recipients without variables' do
    admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'rd.ok@demo.local', sub: 'sub-rd-ok')
    cfg = create_wa_channel(workspace_a, phone: '+201200005202', pn_id: 'pn-rd-2', tag: 'rd_2')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Funnel Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed', skipped: { 'opted_out' => 2 }
    )
    Omni::CampaignRecipient.create!(campaign: camp, account: workspace_a, phone_e164: '+201200001001',
                                    phone_hmac: Omni::PhoneHmac.for_phone('+201200001001'), status: 'sent', sent_at: 1.hour.ago,
                                    variables: ['HiddenVar'])
    Omni::CampaignRecipient.create!(campaign: camp, account: workspace_a, phone_e164: '+201200001002',
                                    phone_hmac: Omni::PhoneHmac.for_phone('+201200001002'), status: 'delivered',
                                    sent_at: 1.hour.ago, delivered_at: 50.minutes.ago)
    Omni::CampaignRecipient.create!(campaign: camp, account: workspace_a, phone_e164: '+201200001003',
                                    phone_hmac: Omni::PhoneHmac.for_phone('+201200001003'), status: 'read',
                                    sent_at: 1.hour.ago, delivered_at: 50.minutes.ago, read_at: 40.minutes.ago,
                                    replied_at: 30.minutes.ago)
    Omni::CampaignRecipient.create!(campaign: camp, account: workspace_a, phone_e164: '+201200001004',
                                    phone_hmac: Omni::PhoneHmac.for_phone('+201200001004'), status: 'failed',
                                    failed_at: 20.minutes.ago, error_code: '131026', error_title: 'Message undeliverable')

    get '/api/omni/v1/campaigns?page=1&limit=1', headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['pagination']).to include('total' => 1, 'limit' => 1, 'page' => 1,
                                                          'totalPages' => 1, 'hasNextPage' => false, 'hasPrevPage' => false)
    item = response.parsed_body['data'].first
    expect(item['channel']['phone_masked']).to include('••••')
    expect(item['counters']).to eq('total' => 4, 'sent' => 3, 'delivered' => 2, 'read' => 1,
                                   'failed' => 1, 'replied' => 1, 'skipped' => 2,
                                   'pending' => 0, 'held' => 0, 'unknown' => 0, 'cancelled' => 0, 'suppressed' => 0)
    expect(response.body).not_to include('201200005202')

    get "/api/omni/v1/campaigns/#{camp.id}", headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['failure_reasons']).to eq([
                                                            { 'error_code' => '131026', 'error_title' => 'Message undeliverable',
                                                              'count' => 1 }
                                                          ])

    get "/api/omni/v1/campaigns/#{camp.id}/recipients?status=failed&page=1", headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['data'].size).to eq(1)
    expect(response.parsed_body['data'].first['phone_masked']).to include('••••')
    expect(response.body).not_to include('201200001004')
    expect(response.body).not_to include('HiddenVar')
  end

  it 'counts rows held back on purpose as skipped, not failed, and the rest add up to the total' do
    cfg = create_wa_channel(workspace_a, phone: '+201200005299', pn_id: 'pn-rd-9', tag: 'rd_9')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, name: 'Parts', template_name: 'demo_tpl',
      template_language: 'en_US', template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running'
    )
    rows = [%w[failed customer_opted_out], %w[failed cooldown], %w[failed frequency_cap], %w[failed 131026],
            %w[unknown timeout], ['held'], ['sending'], ['pending']]
    rows.each_with_index do |(status, code), i|
      phone = "+20120000#{1500 + i}"
      Omni::CampaignRecipient.create!(campaign: camp, account: workspace_a, phone_e164: phone,
                                      phone_hmac: Omni::PhoneHmac.for_phone(phone), status: status, error_code: code)
    end

    expect(Omni::CampaignCountersService.for_campaign(camp))
      .to include(total: 8, failed: 1, suppressed: 3, unknown: 1, held: 1, pending: 2, sent: 0)
    expect(Omni::CampaignSerializer.top_failure_reasons(camp).pluck(:error_code)).to eq(['131026'])
  end

  it 'computes counters for 100,000 recipients in under 50 ms via a single GROUP BY query' do
    admin, _admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'rd.perf@demo.local', sub: 'sub-rd-perf')
    cfg = create_wa_channel(workspace_a, phone: '+201200005203', pn_id: 'pn-rd-3', tag: 'rd_3')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Perf 100k',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed', audience_rows: 100_000
    )

    ActiveRecord::Base.connection.execute(<<~SQL.squish)
      INSERT INTO omni.campaign_recipients (campaign_id, account_id, phone_hmac, status, replied_at, created_at, updated_at)
      SELECT #{camp.id}, #{workspace_a.id}, md5(g::text),
             CASE WHEN g % 10 = 0 THEN 'failed' WHEN g % 4 = 0 THEN 'read' WHEN g % 3 = 0 THEN 'delivered' ELSE 'sent' END,
             CASE WHEN g % 20 = 0 THEN NOW() ELSE NULL END,
             NOW(), NOW()
      FROM generate_series(1, 100000) AS g
    SQL
    ActiveRecord::Base.connection.execute('ANALYZE omni.campaign_recipients')

    counters = nil
    # Warm plan cache once, then measure the steady-state GROUP BY query.
    Omni::CampaignCountersService.for_campaign(camp)
    Redis::Alfred.delete(Omni::CampaignCountersService.kept_key(camp, 'tally')) # the query, not the kept numbers
    elapsed_ms = Benchmark.realtime { counters = Omni::CampaignCountersService.for_campaign(camp) } * 1000.0
    puts "[CAMPAIGN_COUNTERS] 100,000 people: #{elapsed_ms.round(1)} ms"
    expect(counters).to include(total: 100_000, replied: 5_000, suppressed: 0)
    expect(elapsed_ms).to be < 50.0
  end
end
