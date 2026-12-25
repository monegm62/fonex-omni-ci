# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign creation (S3.1)', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Camp Create WS A') }
  let!(:workspace_b) { Account.create!(name: 'Camp Create WS B') }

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

  def create_wa_channel(account, phone:, pn_id:, tag:, status: 'connected', templates: nil)
    templates ||= [
      { 'name' => 'promo_msg', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
        'components' => [{ 'type' => 'BODY', 'text' => 'Hi {{1}}' }] },
      { 'name' => 'otp_tpl', 'language' => 'en_US', 'category' => 'AUTHENTICATION', 'status' => 'APPROVED',
        'components' => [{ 'type' => 'BODY', 'text' => 'Code {{1}}' }] },
      { 'name' => 'paused_tpl', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'PAUSED',
        'components' => [{ 'type' => 'BODY', 'text' => 'Paused {{1}}' }] }
    ]
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'secret-tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-c', 'app_secret' => 'sec' }
    )
    ch.update_column(:message_templates, templates)
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(
      account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag, connection_status: status
    )
  end

  def create_upload(account:, cfg:, rows:, skipped: {}, expires_at: 10.hours.from_now, columns: %w[phone name])
    Omni::CampaignAudienceUpload.create!(
      account: account, channel_config: cfg, file_name: 'list.csv', columns: columns,
      rows: rows, row_count: rows.size, valid_count: rows.size, skipped: skipped, expires_at: expires_at
    )
  end

  it 'enforces admin RBAC and workspace isolation on create' do
    _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'cr.ag@demo.local', sub: 'sub-cr-ag')
    _admin_b, admin_b_h = provision_user(workspace: workspace_b, role: 'admin', email: 'cr.b@demo.local', sub: 'sub-cr-b')
    cfg_a = create_wa_channel(workspace_a, phone: '+201200005101', pn_id: 'pn-cr-1', tag: 'cr_1')
    upload = create_upload(account: workspace_a, cfg: cfg_a,
                           rows: [['+201200000101', Omni::PhoneHmac.for_phone('+201200000101'), ['Nadia']]])

    payload = {
      idempotency_key: SecureRandom.uuid, name: 'Promo', channel_id: cfg_a.id,
      template_name: 'promo_msg', language: 'en_US', audience_upload_id: upload.id
    }

    post '/api/omni/v1/campaigns', params: payload, headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/campaigns', params: payload, headers: admin_b_h, as: :json
    expect(response).to have_http_status(:not_found)
  end

  it 'validates channel, template, upload ownership/expiry, and variables' do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'cr.val@demo.local', sub: 'sub-cr-val')
    cfg_disc = create_wa_channel(workspace_a, phone: '+201200005102', pn_id: 'pn-cr-2', tag: 'cr_2', status: 'disconnected')
    cfg_ok = create_wa_channel(workspace_a, phone: '+201200005103', pn_id: 'pn-cr-3', tag: 'cr_3')
    cfg_other = create_wa_channel(workspace_a, phone: '+201200005104', pn_id: 'pn-cr-4', tag: 'cr_4')
    row = [['+201200000102', Omni::PhoneHmac.for_phone('+201200000102'), ['Alice']]]

    up_disc = create_upload(account: workspace_a, cfg: cfg_disc, rows: row)
    post '/api/omni/v1/campaigns', params: {
      idempotency_key: SecureRandom.uuid, name: 'D', channel_id: cfg_disc.id,
      template_name: 'promo_msg', language: 'en_US', audience_upload_id: up_disc.id
    }, headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    up_ok = create_upload(account: workspace_a, cfg: cfg_ok, rows: row)
    %w[otp_tpl paused_tpl].each do |tpl|
      post '/api/omni/v1/campaigns', params: {
        idempotency_key: SecureRandom.uuid, name: tpl, channel_id: cfg_ok.id,
        template_name: tpl, language: 'en_US', audience_upload_id: up_ok.id
      }, headers: admin_h, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
    end

    up_exp = create_upload(account: workspace_a, cfg: cfg_ok, rows: row, expires_at: 1.minute.ago)
    post '/api/omni/v1/campaigns', params: {
      idempotency_key: SecureRandom.uuid, name: 'Exp', channel_id: cfg_ok.id,
      template_name: 'promo_msg', language: 'en_US', audience_upload_id: up_exp.id
    }, headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    up_wrong_ch = create_upload(account: workspace_a, cfg: cfg_other, rows: row)
    post '/api/omni/v1/campaigns', params: {
      idempotency_key: SecureRandom.uuid, name: 'Wrong', channel_id: cfg_ok.id,
      template_name: 'promo_msg', language: 'en_US', audience_upload_id: up_wrong_ch.id
    }, headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    up_short = create_upload(account: workspace_a, cfg: cfg_ok,
                             rows: [['+201200000102', Omni::PhoneHmac.for_phone('+201200000102'), []]], columns: %w[phone])
    post '/api/omni/v1/campaigns', params: {
      idempotency_key: SecureRandom.uuid, name: 'Vars', channel_id: cfg_ok.id,
      template_name: 'promo_msg', language: 'en_US', audience_upload_id: up_short.id
    }, headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it 'handles idempotency (201, 200 replay, 409 conflict), deletes upload, re-applies skips, and batches queries' do
    admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'cr.ok@demo.local', sub: 'sub-cr-ok')
    cfg = create_wa_channel(workspace_a, phone: '+201200005105', pn_id: 'pn-cr-5', tag: 'cr_5')
    Omni::WorkspaceSetting.create!(account: workspace_a, campaign_require_consent: true,
                                   campaign_frequency_cap: 2, campaign_frequency_cap_days: 7)

    p_ok = '+201200000201'
    p_opt = '+201200000202'
    p_noc = '+201200000203'
    p_cap = '+201200000204'
    p_cool = '+201200000205'

    [p_ok, p_opt, p_cap, p_cool].each do |p|
      Omni::MarketingConsent.create!(account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone(p),
                                     category: 'MARKETING', source: 'web_form', given_at: 1.day.ago)
    end
    Omni::CampaignOptOut.create!(account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone(p_opt), source: 'keyword')
    Omni::CampaignCooldown.create!(account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone(p_cool),
                                   reason_code: '131049', cooldown_until: 20.hours.from_now)

    prev = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Prev',
      template_name: 'promo_msg', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
    prev2 = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Prev2',
      template_name: 'promo_msg', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
    [prev, prev2].each do |c|
      Omni::CampaignRecipient.create!(campaign: c, account: workspace_a, phone_e164: p_cap,
                                      phone_hmac: Omni::PhoneHmac.for_phone(p_cap), status: 'sent', sent_at: 2.days.ago)
    end

    rows = [p_ok, p_opt, p_noc, p_cap, p_cool].map { |p| [p, Omni::PhoneHmac.for_phone(p), ['SecretName']] }
    upload = create_upload(account: workspace_a, cfg: cfg, rows: rows, skipped: { 'invalid' => 3 })

    key = SecureRandom.uuid
    payload = {
      idempotency_key: key, name: 'Spring Launch', channel_id: cfg.id,
      template_name: 'promo_msg', language: 'en_US', audience_upload_id: upload.id
    }

    sql_count = 0
    counter = lambda do |_n, _s, _f, _id, ev|
      next if ev[:name] == 'SCHEMA'

      sql_count += 1 if ev[:sql].include?('campaign_recipients') && ev[:sql].start_with?('SELECT')
    end

    expect(Omni::CampaignDispatchJob).to receive(:perform_later).once
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record') do
      post '/api/omni/v1/campaigns', params: payload, headers: admin_h, as: :json
    end
    expect(response).to have_http_status(:created)
    expect(sql_count).to be <= 2

    body = response.parsed_body
    expect(body['status']).to eq('running')
    expect(body['counters']['total']).to eq(1)
    expect(body['counters']['skipped']).to eq(7) # 3 invalid + opted_out + no_consent + frequency_cap + cooldown
    expect(Omni::CampaignAudienceUpload.where(id: upload.id)).not_to exist

    # Same key & same body -> 200 with same campaign id
    post '/api/omni/v1/campaigns', params: payload, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['id']).to eq(body['id'])

    # Same key & different body -> 409
    post '/api/omni/v1/campaigns', params: payload.merge(name: 'Different Name'), headers: admin_h, as: :json
    expect(response).to have_http_status(:conflict)

    # Audit log leaks no phone or variable value
    audit = Omni::AuditLog.where(account_id: workspace_a.id, action: 'campaign.created').last
    expect(audit.metadata.to_json).not_to include('201200000201')
    expect(audit.metadata.to_json).not_to include('SecretName')
  end

  it 'creates a scheduled campaign without immediate dispatch' do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'cr.sch@demo.local', sub: 'sub-cr-sch')
    cfg = create_wa_channel(workspace_a, phone: '+201200005106', pn_id: 'pn-cr-6', tag: 'cr_6')
    Omni::WorkspaceSetting.create!(account: workspace_a, campaign_require_consent: false)
    upload = create_upload(account: workspace_a, cfg: cfg,
                           rows: [['+201200000210', Omni::PhoneHmac.for_phone('+201200000210'), ['Nadia']]])

    expect(Omni::CampaignDispatchJob).not_to receive(:perform_later)
    post '/api/omni/v1/campaigns', params: {
      idempotency_key: SecureRandom.uuid, name: 'Later', channel_id: cfg.id,
      template_name: 'promo_msg', language: 'en_US', audience_upload_id: upload.id,
      scheduled_at: 2.hours.from_now.iso8601
    }, headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body['status']).to eq('scheduled')
  end
end
