# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign cancel & resume (S3.6)', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Life WS A') }
  let!(:workspace_b) { Account.create!(name: 'Life WS B') }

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

  def create_wa_channel(account, phone:, pn_id:, tag:, status: 'connected')
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-lf', 'app_secret' => 's' }
    )
    ch.update_columns(
      message_templates: [{ 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'PAUSED',
                            'components' => [{ 'type' => 'BODY', 'text' => 'Hi' }] }],
      phone_number_health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN', 'business_portfolio_id' => 'pf-lf' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud',
                                tag: tag, brand_label: tag, connection_status: status)
  end

  it 'enforces admin RBAC and workspace isolation on cancel and resume' do
    _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'lf.ag@demo.local', sub: 'sub-lf-ag')
    admin_a, _admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'lf.a@demo.local', sub: 'sub-lf-a')
    _admin_b, admin_b_h = provision_user(workspace: workspace_b, role: 'admin', email: 'lf.b@demo.local', sub: 'sub-lf-b')
    cfg = create_wa_channel(workspace_a, phone: '+201200005601', pn_id: 'pn-lf-1', tag: 'lf_1')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin_a, name: 'LF Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'paused', pause_reason: 'template_not_approved'
    )

    %w[cancel resume].each do |action|
      post "/api/omni/v1/campaigns/#{camp.id}/#{action}", headers: agent_h
      expect(response).to have_http_status(:forbidden)
      post "/api/omni/v1/campaigns/#{camp.id}/#{action}", headers: admin_b_h
      expect(response).to have_http_status(:not_found)
    end
  end

  it 'refuses resume with 409 while the pause reason holds, then resumes once cleared and cancels pending rows' do
    admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'lf.ok@demo.local', sub: 'sub-lf-ok')
    cfg = create_wa_channel(workspace_a, phone: '+201200005602', pn_id: 'pn-lf-2', tag: 'lf_2')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Resume Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'paused', pause_reason: 'template_not_approved'
    )
    r_pending = Omni::CampaignRecipient.create!(campaign: camp, account: workspace_a, phone_e164: '+201200006601',
                                                phone_hmac: Omni::PhoneHmac.for_phone('+201200006601'), status: 'pending')

    # Still PAUSED template -> 409
    post "/api/omni/v1/campaigns/#{camp.id}/resume", headers: admin_h
    expect(response).to have_http_status(:conflict)

    # Clear template approval -> 200 and dispatches
    cfg.inbox.channel.update_column(:message_templates, [
                                      { 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
                                        'components' => [{ 'type' => 'BODY', 'text' => 'Hi' }] }
                                    ])
    expect(Omni::CampaignDispatchJob).to receive(:perform_later).with(camp.id)
    post "/api/omni/v1/campaigns/#{camp.id}/resume", headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(camp.reload).to have_attributes(status: 'running', pause_reason: nil)

    # Cancel moves campaign and pending recipients to cancelled
    post "/api/omni/v1/campaigns/#{camp.id}/cancel", headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(camp.reload.status).to eq('cancelled')
    expect(r_pending.reload.status).to eq('cancelled')

    # Cancelling again -> 409
    post "/api/omni/v1/campaigns/#{camp.id}/cancel", headers: admin_h
    expect(response).to have_http_status(:conflict)
  end

  it 'refuses resume on quality RED or active account restriction' do
    admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'lf.red@demo.local', sub: 'sub-lf-red')
    cfg = create_wa_channel(workspace_a, phone: '+201200005603', pn_id: 'pn-lf-3', tag: 'lf_3', status: 'warning')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Restricted',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'paused', pause_reason: 'account_restricted'
    )
    post "/api/omni/v1/campaigns/#{camp.id}/resume", headers: admin_h
    expect(response).to have_http_status(:conflict)
  end
end
