# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign privacy, retention, and erase-by-number (S3.8)', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Priv WS A') }
  let!(:workspace_b) { Account.create!(name: 'Priv WS B') }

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
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-pv', 'app_secret' => 's' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  it 'enforces admin RBAC and workspace isolation on DELETE /campaign-recipients/by-number and leaves no PII in audit' do
    _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'pv.ag@demo.local', sub: 'sub-pv-ag')
    admin_a, admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'pv.a@demo.local', sub: 'sub-pv-a')
    admin_b, _admin_b_h = provision_user(workspace: workspace_b, role: 'admin', email: 'pv.b@demo.local', sub: 'sub-pv-b')
    cfg_a = create_wa_channel(workspace_a, phone: '+201200005801', pn_id: 'pn-pv-1', tag: 'pv_1')
    cfg_b = create_wa_channel(workspace_b, phone: '+201200005802', pn_id: 'pn-pv-2', tag: 'pv_2')

    phone = '+201200009001'
    hmac = Omni::PhoneHmac.for_phone(phone)
    camp_a = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg_a, inbox: cfg_a.inbox, creator: admin_a, name: 'A',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
    camp_b = Omni::Campaign.create!(
      account: workspace_b, channel_config: cfg_b, inbox: cfg_b.inbox, creator: admin_b, name: 'B',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
    rec_a = Omni::CampaignRecipient.create!(campaign: camp_a, account: workspace_a, phone_e164: phone,
                                            phone_hmac: hmac, status: 'sent', variables: ['SecretA'])
    rec_b = Omni::CampaignRecipient.create!(campaign: camp_b, account: workspace_b, phone_e164: phone,
                                            phone_hmac: hmac, status: 'sent', variables: ['SecretB'])

    delete '/api/omni/v1/campaign-recipients/by-number', params: { phone_number: phone }, headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    delete '/api/omni/v1/campaign-recipients/by-number', params: { phone_number: phone }, headers: admin_a_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['deleted_count']).to eq(1)
    expect(response.body).not_to include('201200009001')
    expect(Omni::CampaignRecipient.where(id: rec_a.id)).not_to exist
    expect(Omni::CampaignRecipient.where(id: rec_b.id)).to exist

    audit = Omni::AuditLog.where(account_id: workspace_a.id, action: 'campaign.recipient_erased').last
    expect(audit.metadata.to_json).not_to include('201200009001')
    expect(audit.metadata['phone_last4']).to eq('…9001')
  end

  it 'purges variables and phone_e164 past retention days while preserving stats, opt-outs, consents, and cooldowns' do
    admin, _admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'pv.rt@demo.local', sub: 'sub-pv-rt')
    cfg = create_wa_channel(workspace_a, phone: '+201200005803', pn_id: 'pn-pv-3', tag: 'pv_3')
    Omni::WorkspaceSetting.create!(account: workspace_a, campaign_retention_days: 30)

    old_camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Old',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed', completed_at: 35.days.ago
    )
    fresh_camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Fresh',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed', completed_at: 5.days.ago
    )

    hmac = Omni::PhoneHmac.for_phone('+201200009011')
    old_rec = Omni::CampaignRecipient.create!(campaign: old_camp, account: workspace_a, phone_e164: '+201200009011',
                                              phone_hmac: hmac, status: 'read', sent_at: 35.days.ago,
                                              read_at: 35.days.ago, variables: ['OldSecret'])
    fresh_rec = Omni::CampaignRecipient.create!(campaign: fresh_camp, account: workspace_a, phone_e164: '+201200009012',
                                                phone_hmac: Omni::PhoneHmac.for_phone('+201200009012'), status: 'sent',
                                                sent_at: 5.days.ago, variables: ['KeepMe'])
    opt_out = Omni::CampaignOptOut.create!(account: workspace_a, phone_hmac: hmac, source: 'keyword')
    consent = Omni::MarketingConsent.create!(account: workspace_a, phone_hmac: hmac, category: 'MARKETING',
                                             source: 'web_form', given_at: 40.days.ago)
    cooldown = Omni::CampaignCooldown.record_block!(account_id: workspace_a.id, phone_hmac: hmac)

    Omni::CampaignRetentionJob.perform_now

    expect(old_rec.reload).to have_attributes(phone_e164: nil, encrypted_variables: nil, phone_hmac: hmac, status: 'read')
    expect(old_camp.reload.data_purged_at).to be_present
    expect(fresh_rec.reload.phone_e164).to eq('+201200009012')
    expect(Omni::CampaignOptOut.where(id: opt_out.id)).to exist
    expect(Omni::MarketingConsent.where(id: consent.id)).to exist
    expect(Omni::CampaignCooldown.where(id: cooldown.id)).to exist
    expect(Omni::CronSchedule.schedule_hash[Omni::CronSchedule::CAMPAIGN_RETENTION_JOB_NAME])
      .to include('cron' => '15 3 * * *', 'class' => 'Omni::CampaignRetentionJob')
    expect(Rack::Attack.throttles.keys).to include('omni/campaigns/create/workspace')
  end
end
