# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign channel templates & portfolio messaging limit', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Campaign API WS A') }
  let!(:workspace_b) { Account.create!(name: 'Campaign API WS B') }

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
    end
    Omni::OidcIdentity.find_or_create_by!(issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: sub) do |id|
      id.user = user
      id.omni_role = role
      id.last_synced_at = Time.current
    end
    AccountUser.find_or_create_by!(account: workspace, user: user) { |au| au.role = role == 'admin' ? :administrator : :agent }
    Omni::WorkspaceMembership.find_or_create_by!(account: workspace, user: user) do |m|
      m.role = role
    end
    [user, { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }]
  end

  def create_wa_channel(account, phone:, pn_id:, waba_id:, tag:, templates: [], health: {}, checked_at: nil)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: {
        'api_key' => 'demo-token', 'phone_number_id' => pn_id,
        'business_account_id' => waba_id, 'app_secret' => 'demo-secret'
      }
    )
    ch.update_columns(
      message_templates: templates,
      phone_number_health: health,
      phone_number_health_checked_at: checked_at
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  describe 'GET /api/omni/v1/channels/:id/templates' do
    it 'extends approved templates with parameter_format, header, body_variables and buttons while keeping existing fields' do
      _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'tpl.agent@demo.local', sub: 'sub-tpl-a')
      _admin_b, admin_b_h = provision_user(workspace: workspace_a, role: 'admin', email: 'tpl.adm@demo.local', sub: 'sub-tpl-adm')
      _other_admin, other_h = provision_user(workspace: workspace_b, role: 'admin', email: 'tpl.b@demo.local', sub: 'sub-tpl-b')

      cfg = create_wa_channel(
        workspace_a,
        phone: '+201200000301', pn_id: 'pn-tpl-1', waba_id: 'waba-tpl-1', tag: 'wa_tpl_1',
        templates: [
          {
            'name' => 'promo_positional', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
            'parameter_format' => 'POSITIONAL',
            'components' => [
              { 'type' => 'HEADER', 'format' => 'TEXT', 'text' => 'Hello {{1}}' },
              { 'type' => 'BODY', 'text' => 'Hi {{1}}, save {{2}}% today {{1}}!' },
              { 'type' => 'BUTTONS', 'buttons' => [
                { 'type' => 'URL', 'text' => 'Shop now', 'url' => 'https://demo.local/p/{{1}}' },
                { 'type' => 'QUICK_REPLY', 'text' => 'Stop' }
              ] }
            ]
          },
          {
            'name' => 'order_named', 'language' => 'ar', 'category' => 'UTILITY', 'status' => 'APPROVED',
            'parameter_format' => 'NAMED',
            'components' => [
              { 'type' => 'HEADER', 'format' => 'IMAGE' },
              { 'type' => 'BODY', 'text' => 'مرحبا {{first_name}} طلبك {{order_id}}' }
            ]
          },
          {
            'name' => 'paused_tpl', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'PAUSED',
            'components' => [{ 'type' => 'BODY', 'text' => 'Paused' }]
          }
        ]
      )
      expect(admin_b_h).to be_present

      get "/api/omni/v1/channels/#{cfg.id}/templates", headers: agent_h
      expect(response).to have_http_status(:ok)
      templates = response.parsed_body['templates']
      expect(templates.pluck('name')).to eq(%w[promo_positional order_named])

      first = templates.first
      expect(first).to include(
        'name' => 'promo_positional', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
        'body_text' => 'Hi {{1}}, save {{2}}% today {{1}}!', 'variable_count' => 2,
        'parameter_format' => 'positional',
        'header' => { 'format' => 'TEXT', 'has_variable' => true },
        'body_variables' => %w[1 2],
        'buttons' => [
          { 'type' => 'URL', 'url_has_variable' => true, 'text' => 'Shop now' },
          { 'type' => 'QUICK_REPLY', 'url_has_variable' => false, 'text' => 'Stop' }
        ]
      )

      second = templates.second
      expect(second).to include(
        'parameter_format' => 'named',
        'header' => { 'format' => 'IMAGE', 'has_variable' => false },
        'body_variables' => %w[first_name order_id],
        'buttons' => []
      )

      get "/api/omni/v1/channels/#{cfg.id}/templates", headers: other_h
      expect(response).to have_http_status(:not_found)
    end
  end

  describe 'GET /api/omni/v1/channels/:id/messaging-limit' do
    it 'requires admin role and isolates workspaces' do
      _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'ml.ag@demo.local', sub: 'sub-ml-ag')
      _sup, sup_h = provision_user(workspace: workspace_a, role: 'supervisor', email: 'ml.sup@demo.local', sub: 'sub-ml-sup')
      _admin_b, admin_b_h = provision_user(workspace: workspace_b, role: 'admin', email: 'ml.b@demo.local', sub: 'sub-ml-b')
      cfg = create_wa_channel(workspace_a, phone: '+201200000302', pn_id: 'pn-ml-1', waba_id: 'waba-ml-1', tag: 'wa_ml_1',
                                           checked_at: 2.minutes.ago,
                                           health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN' })

      get "/api/omni/v1/channels/#{cfg.id}/messaging-limit", headers: agent_h
      expect(response).to have_http_status(:forbidden)

      get "/api/omni/v1/channels/#{cfg.id}/messaging-limit", headers: sup_h
      expect(response).to have_http_status(:forbidden)

      get "/api/omni/v1/channels/#{cfg.id}/messaging-limit", headers: admin_b_h
      expect(response).to have_http_status(:not_found)
    end

    it 'returns fresh stored portfolio limit without calling Meta and counts portfolio sends in 24h' do
      admin_a, admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'ml.adm@demo.local', sub: 'sub-ml-adm')
      cfg1 = create_wa_channel(
        workspace_a, phone: '+201200000303', pn_id: 'pn-ml-p1', waba_id: 'waba-ml-p', tag: 'wa_ml_p1',
                     checked_at: 5.minutes.ago,
                     health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN',
                               'business_portfolio_id' => 'pf-100' }
      )
      cfg2 = create_wa_channel(
        workspace_a, phone: '+201200000304', pn_id: 'pn-ml-p2', waba_id: 'waba-ml-p', tag: 'wa_ml_p2',
                     checked_at: 5.minutes.ago,
                     health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN',
                               'business_portfolio_id' => 'pf-100' }
      )

      campaign = Omni::Campaign.create!(
        account: workspace_a, channel_config: cfg2, inbox: cfg2.inbox, creator: admin_a,
        name: 'Portfolio Camp', template_name: 'promo', template_language: 'en_US',
        template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running'
      )
      Omni::CampaignRecipient.create!(
        campaign: campaign, account: workspace_a, phone_e164: '+201200000901',
        phone_hmac: Omni::PhoneHmac.for_phone('+201200000901'), status: 'sent', sent_at: 2.hours.ago
      )

      contact = Contact.create!(account: workspace_a, name: 'Test User', phone_number: '+201200000902')
      ci = ContactInbox.create!(contact: contact, inbox: cfg1.inbox, source_id: '201200000902')
      conv = Conversation.create!(account: workspace_a, inbox: cfg1.inbox, contact: contact, contact_inbox: ci)
      conv.messages.create!(account: workspace_a, inbox: cfg1.inbox, sender: admin_a, message_type: :template,
                            content: 'Hi', created_at: 1.hour.ago)
      # Inserted campaign reply context message (S5) must not be double-counted.
      conv.messages.create!(account: workspace_a, inbox: cfg1.inbox, sender: admin_a, message_type: :template,
                            content: 'Inserted', created_at: 1.hour.ago, content_attributes: { 'campaign_id' => campaign.id })

      # A person the campaign already reached, and two templates to one person, count once each.
      again = Contact.create!(account: workspace_a, name: 'Again User', phone_number: '+201200000901')
      again_ci = ContactInbox.create!(contact: again, inbox: cfg1.inbox, source_id: '201200000901')
      again_conv = Conversation.create!(account: workspace_a, inbox: cfg1.inbox, contact: again, contact_inbox: again_ci)
      [again_conv, conv].each do |thread|
        thread.messages.create!(account: workspace_a, inbox: cfg1.inbox, sender: admin_a, message_type: :template, content: 'Hi')
      end

      get "/api/omni/v1/channels/#{cfg1.id}/messaging-limit", headers: admin_a_h
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body).to include(
        'scope' => 'portfolio',
        'tier' => 'TIER_2K',
        'unique_contacts_per_24h' => 2000,
        'template_sent_24h' => 2,
        'quality_rating' => 'GREEN'
      )
      expect(response.parsed_body['checked_at']).to be_present
    end

    it 'refreshes stale health from Meta and falls back to stored value on failure' do
      _admin_a, admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'ml.stale@demo.local', sub: 'sub-ml-st')
      cfg = create_wa_channel(
        workspace_a, phone: '+201200000305', pn_id: 'pn-ml-s1', waba_id: 'waba-ml-s1', tag: 'wa_ml_s1',
                     checked_at: 20.minutes.ago,
                     health: { 'messaging_limit_tier' => 'TIER_250', 'quality_rating' => 'YELLOW' }
      )

      stub_request(:get, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-ml-s1\b})
        .to_return(status: 200, headers: { 'Content-Type' => 'application/json' },
                   body: { id: 'pn-ml-s1', quality_rating: 'GREEN',
                           whatsapp_business_manager_messaging_limit: 'TIER_10K' }.to_json)
      stub_request(:get, %r{\Ahttps://graph\.facebook\.com/[^/]+/waba-ml-s1\b})
        .to_return(status: 200, headers: { 'Content-Type' => 'application/json' },
                   body: { id: 'waba-ml-s1', name: 'Demo WABA',
                           owner_business_info: { id: 'pf-999', name: 'Demo Biz' } }.to_json)

      get "/api/omni/v1/channels/#{cfg.id}/messaging-limit", headers: admin_a_h
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body).to include(
        'scope' => 'portfolio', 'tier' => 'TIER_10K', 'unique_contacts_per_24h' => 10_000, 'quality_rating' => 'GREEN'
      )

      # Unknown tier must return null (unknown), never unlimited.
      cfg.inbox.channel.update_columns(phone_number_health_checked_at: 30.minutes.ago,
                                       phone_number_health: { 'messaging_limit_tier' => 'TIER_FUTURE_X', 'quality_rating' => 'GREEN' })
      stub_request(:get, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-ml-s1\b})
        .to_return(status: 500, body: { error: { message: 'meta down' } }.to_json)

      get "/api/omni/v1/channels/#{cfg.id}/messaging-limit", headers: admin_a_h
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['tier']).to be_nil
      expect(response.parsed_body['unique_contacts_per_24h']).to be_nil
    end
  end
end
