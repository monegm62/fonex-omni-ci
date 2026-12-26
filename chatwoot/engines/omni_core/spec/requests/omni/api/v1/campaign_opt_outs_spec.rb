# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign opt-outs, shared marketing guard, and stop keywords', type: :request do
  let!(:workspace_a) { Account.create!(name: 'OptOut WS A') }
  let!(:workspace_b) { Account.create!(name: 'OptOut WS B') }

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
    Omni::WorkspaceMembership.find_or_create_by!(account: workspace, user: user) { |m| m.role = role }
    [user, { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }]
  end

  def create_wa_channel(account, phone:, pn_id:, tag:)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-oo', 'app_secret' => 'sec' }
    )
    ch.update_column(:message_templates, [
                       { 'name' => 'promo_mkt', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
                         'components' => [{ 'type' => 'BODY', 'text' => 'Offer for {{1}}' }] },
                       { 'name' => 'order_util', 'language' => 'en_US', 'category' => 'UTILITY', 'status' => 'APPROVED',
                         'components' => [{ 'type' => 'BODY', 'text' => 'Order {{1}} shipped' }] }
                     ])
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  it 'manages PUT /campaign-opt-outs with admin RBAC, consent withdrawal, tenant isolation, and masked audit' do
    _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'oo.ag@demo.local', sub: 'sub-oo-ag')
    _admin_a, admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'oo.adm@demo.local', sub: 'sub-oo-adm')
    _admin_b, admin_b_h = provision_user(workspace: workspace_b, role: 'admin', email: 'oo.b@demo.local', sub: 'sub-oo-b')

    phone = '+201200007701'
    hmac = Omni::PhoneHmac.for_phone(phone)
    consent = Omni::MarketingConsent.create!(
      account: workspace_a, phone_hmac: hmac, category: 'MARKETING', source: 'web_form', given_at: 2.days.ago
    )

    put '/api/omni/v1/campaign-opt-outs', params: { phone_number: phone, subscribed: false }, headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    put '/api/omni/v1/campaign-opt-outs', params: { phone_number: 'bad', subscribed: false }, headers: admin_a_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    put '/api/omni/v1/campaign-opt-outs', params: { phone_number: phone, subscribed: false }, headers: admin_a_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['subscribed']).to be(false)
    expect(response.parsed_body['phone_masked']).to include('••••')
    expect(Omni::CampaignOptOut.for_account(workspace_a.id).where(phone_hmac: hmac)).to exist
    expect(Omni::CampaignOptOut.for_account(workspace_b.id).where(phone_hmac: hmac)).not_to exist
    expect(consent.reload.withdrawn_at).to be_present

    audit = Omni::AuditLog.where(account_id: workspace_a.id, action: 'campaign.opt_out_updated').order(:id).last
    expect(audit.metadata.to_json).not_to include('201200007701')
    expect(admin_b_h).to be_present

    put '/api/omni/v1/campaign-opt-outs', params: { phone_number: phone, subscribed: true }, headers: admin_a_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(Omni::CampaignOptOut.for_account(workspace_a.id).where(phone_hmac: hmac)).not_to exist
    expect(consent.reload.withdrawn_at).to be_present
  end

  it "raises a user_preferences opt-out to the admin's source, so a Meta resume cannot remove it" do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'oo.up@demo.local', sub: 'sub-oo-up')
    phone = '+201200007702'
    row = Omni::CampaignOptOut.create!(account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone(phone), source: 'user_preferences')

    put '/api/omni/v1/campaign-opt-outs', params: { phone_number: phone, subscribed: false, source: 'manual' }, headers: admin_h, as: :json

    expect(response).to have_http_status(:ok)
    expect(row.reload.source).to eq('manual')
  end

  it 'keeps the phone number out of the request log' do
    filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)

    expect(filter.filter('phone_number' => '+201200000001', 'phone_number_id' => '42'))
      .to eq('phone_number' => '[FILTERED]', 'phone_number_id' => '42')
  end

  it 'blocks MARKETING templates everywhere via the shared guard while allowing UTILITY and ordinary replies' do
    admin_a, admin_a_h = provision_user(workspace: workspace_a, role: 'admin', email: 'gd.adm@demo.local', sub: 'sub-gd-adm')
    cfg = create_wa_channel(workspace_a, phone: '+201200004201', pn_id: 'pn-gd-1', tag: 'gd_1')
    InboxMember.create!(inbox: cfg.inbox, user: admin_a)

    opted_phone = '+201200007702'
    Omni::CampaignOptOut.create!(account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone(opted_phone), source: 'manual')

    # Outbound MARKETING blocked before creating contact or conversation.
    expect do
      post '/api/omni/v1/inbox/outbound/whatsapp-template',
           params: { channel_id: cfg.id, phone_number: opted_phone, template_name: 'promo_mkt',
                     language: 'en_US', body_params: ['Customer'] },
           headers: admin_a_h, as: :json
    end.not_to change(Contact, :count)
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body['error']).to eq('customer_opted_out')

    # Existing conversation: Inbox MARKETING blocked, UTILITY and ordinary reply allowed.
    contact = Contact.create!(account: workspace_a, name: 'Opted Demo', phone_number: opted_phone)
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200007702')
    conv = Conversation.create!(account: workspace_a, inbox: cfg.inbox, contact: contact, contact_inbox: ci, assignee: admin_a)
    conv.messages.create!(account: workspace_a, inbox: cfg.inbox, sender: contact, message_type: :incoming, content: 'Hi')

    post "/api/omni/v1/inbox/conversations/#{conv.id}/templates",
         params: { template_name: 'promo_mkt', language: 'en_US', body_params: ['Customer'] },
         headers: admin_a_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body['error']).to eq('customer_opted_out')

    post "/api/omni/v1/inbox/conversations/#{conv.id}/templates",
         params: { template_name: 'order_util', language: 'en_US', body_params: ['#123'] },
         headers: admin_a_h, as: :json
    expect(response).to have_http_status(:created)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'message', content: 'Happy to help!' }, headers: admin_a_h, as: :json
    expect(response).to have_http_status(:created)

    # Chatwoot direct SendOnWhatsappService path also blocked without calling Meta.
    direct_msg = conv.messages.create!(
      account: workspace_a, inbox: cfg.inbox, sender: admin_a, message_type: :template, content: 'Offer',
      additional_attributes: { 'template_params' => { 'name' => 'promo_mkt', 'language' => 'en_US',
                                                      'processed_params' => { 'body' => { '1' => 'Customer' } } } }
    )
    expect(cfg.inbox.channel).not_to receive(:send_template)
    Whatsapp::SendOnWhatsappService.new(message: direct_msg).perform
    expect(direct_msg.reload).to have_attributes(status: 'failed', external_error: 'customer_opted_out')

    # BSUID-only opt-out also blocks MARKETING templates.
    bsuid = 'EG.444555666777'
    Omni::CampaignOptOut.create!(account: workspace_a, bsuid_hmac: Omni::PhoneHmac.for_bsuid(bsuid), source: 'user_preferences')
    expect do
      Omni::MarketingOptOutGuard.ensure_allowed!(
        account: workspace_a, channel: cfg.inbox.channel, recipient: bsuid, template_name: 'promo_mkt', language: 'en_US'
      )
    end.to raise_error(Omni::MarketingOptOutGuard::CustomerOptedOutError)
  end

  describe 'a MARKETING template to one person' do
    let(:phone) { '+201200007710' }
    let(:identity) { { account_id: workspace_a.id, phone_hmac: Omni::PhoneHmac.for_phone(phone) } }
    let(:channel_config) { create_wa_channel(workspace_a, phone: '+201200004210', pn_id: 'pn-mk-1', tag: 'mk_1') }
    let(:sales) { provision_user(workspace: workspace_a, role: 'agent', email: 'mk.ag@demo.local', sub: 'sub-mk-ag') }

    before do
      InboxMember.create!(inbox: channel_config.inbox, user: sales.first)
      stub_request(:post, %r{/pn-mk-1/messages}).to_return do
        { status: 200, headers: { 'Content-Type' => 'application/json' },
          body: { messages: [{ id: "wamid.#{SecureRandom.hex(4)}" }] }.to_json }
      end
    end

    def start(template = 'promo_mkt', **more)
      post '/api/omni/v1/inbox/outbound/whatsapp-template',
           params: { channel_id: channel_config.id, phone_number: phone, template_name: template, language: 'en_US',
                     body_params: ['Mona'], **more },
           headers: sales.last, as: :json
      perform_enqueued_jobs(only: SendReplyJob)
      response.parsed_body['error']
    end

    def sent_to_meta = a_request(:post, %r{/pn-mk-1/messages})

    it 'needs a recorded consent, and the agent can record how the person agreed' do
      expect(start).to eq('no_consent')
      expect(Contact.where(phone_number: phone)).to be_empty
      expect(sent_to_meta).not_to have_been_made

      expect(start(consent_source: 'Asked for offers in the shop')).to be_nil
      expect(Omni::MarketingConsent.active.find_by(identity))
        .to have_attributes(source: 'Asked for offers in the shop', created_by: sales.first.id, category: 'MARKETING')
      expect(sent_to_meta).to have_been_made.once
      expect(start).to be_nil # the consent stays on record
    end

    it 'counts in the weekly limit together with campaigns, both ways' do
      expect([start(consent_source: 'Form'), start]).to eq([nil, nil])
      expect(start).to eq('frequency_cap')
      expect(sent_to_meta).to have_been_made.twice
      limit = { account_id: workspace_a.id, cap: 2, window_days: 7 }
      hmac = identity[:phone_hmac]
      expect(Omni::CampaignFrequencyCap.capped_phone_hmacs(hmacs: [hmac], **limit)).to eq(Set[hmac])
      expect(Omni::CampaignFrequencyCap.reserve(recipient_id: 1, phone_hmac: hmac, **limit)).to be(false)
    end

    it 'does not count a template Meta refused, nor one of another company' do
      Omni::MarketingSend.create!(account_id: workspace_b.id, phone_hmac: identity[:phone_hmac], message_id: 1)
      start(consent_source: 'Form')
      Message.where(account_id: workspace_a.id).update_all(status: Message.statuses[:failed])

      expect([start, start, start]).to eq([nil, nil, 'frequency_cap'])
    end

    it 'waits while Meta asks for a pause, and does not hold service templates' do
      Omni::CampaignCooldown.record!(**identity, reason_code: '131049')

      expect(start(consent_source: 'Form')).to eq('cooldown')
      expect(Array.new(3) { start('order_util') }).to eq([nil, nil, nil])
    end

    it 'asks for no consent where the workspace switched that off' do
      Omni::WorkspaceSetting.find_or_create_by!(account: workspace_a).update!(campaign_require_consent: false)

      expect(start).to be_nil
    end

    it 'checks again when the message is sent, whoever made it' do
      start(consent_source: 'Form')
      Omni::MarketingConsent.withdraw_for_phone!(**identity)
      conversation = Conversation.find_by!(account: workspace_a)
      message = conversation.messages.create!(
        account: workspace_a, inbox: conversation.inbox, sender: sales.first, message_type: :template, content: 'Offer',
        additional_attributes: { 'template_params' => { 'name' => 'promo_mkt', 'language' => 'en_US',
                                                        'processed_params' => { 'body' => { '1' => 'Mona' } } } }
      )
      Whatsapp::SendOnWhatsappService.new(message: message).perform

      expect(message.reload).to have_attributes(status: 'failed', external_error: 'no_consent')
      expect(sent_to_meta).to have_been_made.once
    end
  end

  it 'records opt-out on exact stop keywords, ignores phrases, and never blocks inbound messages on error' do
    cfg = create_wa_channel(workspace_a, phone: '+201200004202', pn_id: 'pn-kw-1', tag: 'kw_1')
    contact = Contact.create!(account: workspace_a, name: 'KW Demo', phone_number: '+201200007703')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200007703')
    conv = Conversation.create!(account: workspace_a, inbox: cfg.inbox, contact: contact, contact_inbox: ci)
    hmac = Omni::PhoneHmac.for_phone('+201200007703')

    # Non-exact phrase must NOT opt out.
    conv.messages.create!(account: workspace_a, inbox: cfg.inbox, sender: contact,
                          message_type: :incoming, content: 'stop the order please')
    expect(Omni::CampaignOptOut.for_account(workspace_a.id).where(phone_hmac: hmac)).not_to exist

    # Exact Arabic keyword with spaces and hamza/diacritics MUST opt out and log event.
    conv.messages.create!(account: workspace_a, inbox: cfg.inbox, sender: contact,
                          message_type: :incoming, content: '  الْغَاء  ')
    expect(Omni::CampaignOptOut.for_account(workspace_a.id).find_by(phone_hmac: hmac)&.source).to eq('keyword')
    expect(Omni::ConversationEvent.for_conversation(workspace_a.id, conv.id).where(event_type: 'campaign_opt_out')).to exist

    # Error inside keyword handler must never block message persistence.
    allow(Omni::CampaignKeywordOptOutHandler).to receive(:handle!).and_raise(StandardError, 'boom')
    expect do
      conv.messages.create!(account: workspace_a, inbox: cfg.inbox, sender: contact,
                            message_type: :incoming, content: 'STOP')
    end.to change(Message, :count).by(1)
  end
end
