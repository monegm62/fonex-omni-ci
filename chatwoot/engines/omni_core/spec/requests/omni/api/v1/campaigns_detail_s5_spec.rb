# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign detail and authorized recipient conversation_id (S5.6)', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Detail S5 WS A') }
  let!(:workspace_b) { Account.create!(name: 'Detail S5 WS B') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  def provision_user(workspace:, role:, email:, sub:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => "#{role.capitalize} S5",
                                          'omni_roles' => ["omni_#{role}"])
    user = User.find_or_create_by!(email: email) do |u|
      u.name = "#{role.capitalize} S5"
      u.password = 'Password123!'
      u.display_name = "#{role.capitalize} S5"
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
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => "waba-#{tag}",
                         'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  def create_conversation(account:, inbox:, suffix:)
    contact = Contact.create!(account: account, name: "Demo #{suffix}", phone_number: "+20120000#{suffix}")
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: "20120000#{suffix}")
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: ci, status: :open)
  end

  it 'returns funnel, failure reasons, masked numbers, and omits conversation_path while gating conversation_id' do
    admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'd5.adm@demo.local', sub: 'sub-d5-adm')
    _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'd5.ag@demo.local', sub: 'sub-d5-ag')
    cfg = create_wa_channel(workspace_a, phone: '+201200006101', pn_id: 'pn-d5-1', tag: 'd5_1')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Detail S5 Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed', skipped: { 'opted_out' => 1 }
    )
    conv_allowed = create_conversation(account: workspace_a, inbox: cfg.inbox, suffix: '4101')
    conv_denied = create_conversation(account: workspace_a, inbox: cfg.inbox, suffix: '4102')

    rec_allowed = Omni::CampaignRecipient.create!(
      campaign: camp, account: workspace_a, phone_e164: '+201200004101',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200004101'), status: 'read',
      sent_at: 2.hours.ago, delivered_at: 1.hour.ago, read_at: 30.minutes.ago, replied_at: 10.minutes.ago,
      conversation_id: conv_allowed.id
    )
    rec_denied = Omni::CampaignRecipient.create!(
      campaign: camp, account: workspace_a, phone_e164: '+201200004102',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200004102'), status: 'delivered',
      sent_at: 2.hours.ago, delivered_at: 1.hour.ago, replied_at: 15.minutes.ago,
      conversation_id: conv_denied.id
    )
    Omni::CampaignRecipient.create!(
      campaign: camp, account: workspace_a, phone_e164: '+201200004103',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200004103'), status: 'failed',
      failed_at: 1.hour.ago, error_code: '131026', error_title: 'Undeliverable'
    )

    get "/api/omni/v1/campaigns/#{camp.id}", headers: agent_h
    expect(response).to have_http_status(:forbidden)
    get "/api/omni/v1/campaigns/#{camp.id}/recipients", headers: agent_h
    expect(response).to have_http_status(:forbidden)

    get "/api/omni/v1/campaigns/#{camp.id}", headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['counters']).to include('sent' => 2, 'delivered' => 2, 'read' => 1, 'replied' => 2, 'failed' => 1)
    expect(response.parsed_body['failure_reasons']).to eq([{ 'error_code' => '131026', 'error_title' => 'Undeliverable', 'count' => 1 }])

    # Restrict accessible_relation so only conv_allowed may be opened by this caller.
    allow_any_instance_of(Omni::InboxQueryService).to receive(:accessible_relation)
      .and_return(Conversation.where(account_id: workspace_a.id, id: conv_allowed.id))

    get "/api/omni/v1/campaigns/#{camp.id}/recipients", headers: admin_h
    expect(response).to have_http_status(:ok)
    rows = response.parsed_body['data'].index_by { |row| row['id'] }
    expect(rows[rec_allowed.id]['conversation_id']).to eq(conv_allowed.id)
    expect(rows[rec_denied.id]['conversation_id']).to be_nil
    rows.each_value do |row|
      expect(row).not_to have_key('conversation_path')
      expect(row['phone_masked']).to include('••••')
    end
  end

  it 'checks conversation accessibility in one batched query instead of one query per recipient row' do
    admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'd5.nq@demo.local', sub: 'sub-d5-nq')
    cfg = create_wa_channel(workspace_a, phone: '+201200006102', pn_id: 'pn-d5-2', tag: 'd5_2')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Batch Link Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
    12.times do |idx|
      suffix = (4200 + idx).to_s
      conv = create_conversation(account: workspace_a, inbox: cfg.inbox, suffix: suffix)
      Omni::CampaignRecipient.create!(
        campaign: camp, account: workspace_a, phone_e164: "+20120000#{suffix}",
        phone_hmac: Omni::PhoneHmac.for_phone("+20120000#{suffix}"), status: 'read',
        sent_at: 2.hours.ago, delivered_at: 1.hour.ago, read_at: 30.minutes.ago, replied_at: 10.minutes.ago,
        conversation_id: conv.id
      )
    end

    conv_queries = []
    callback = ->(event) { conv_queries << event.payload[:sql] if event.payload[:sql].to_s.include?('FROM "conversations"') }
    ActiveSupport::Notifications.subscribed(callback, 'sql.active_record') do
      get "/api/omni/v1/campaigns/#{camp.id}/recipients?limit=20", headers: admin_h
    end

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['data'].size).to eq(12)
    expect(conv_queries.size).to be <= 2
  end

  it 'never leaks a conversation_id from workspace B' do
    admin_a, admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'd5.iso@demo.local', sub: 'sub-d5-iso')
    cfg_a = create_wa_channel(workspace_a, phone: '+201200006103', pn_id: 'pn-d5-3', tag: 'd5_3')
    cfg_b = create_wa_channel(workspace_b, phone: '+201200006104', pn_id: 'pn-d5-4', tag: 'd5_4')
    conv_b = create_conversation(account: workspace_b, inbox: cfg_b.inbox, suffix: '4301')
    camp = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg_a, inbox: cfg_a.inbox, creator: admin_a, name: 'Cross Link Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
    rec = Omni::CampaignRecipient.create!(
      campaign: camp, account: workspace_a, phone_e164: '+201200004301',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200004301'), status: 'sent', sent_at: 1.hour.ago
    )
    rec.update_columns(conversation_id: conv_b.id)

    get "/api/omni/v1/campaigns/#{camp.id}/recipients", headers: admin_a_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['data'].first['conversation_id']).to be_nil
  end

  it 'omits conversation_id when the caller passes no access list' do
    rec = Omni::CampaignRecipient.new(id: 1, conversation_id: 42, status: 'read')

    expect(Omni::CampaignSerializer.recipient(rec)[:conversation_id]).to be_nil
  end
end
