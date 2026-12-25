# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — what the campaign screens need (S4)', type: :request do
  # Before the let! lines: RSpec runs them in the order written, and the channel needs these stubs.
  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:workspace) { Account.create!(name: 'Screen WS') }
  let!(:admin) do
    user = User.create!(email: 's4.admin@demo.local', name: 'S4 Admin', password: 'Password123!')
    Omni::OidcIdentity.create!(issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: 'sub-s4', user: user,
                               omni_role: 'admin', last_synced_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :administrator)
    Omni::WorkspaceMembership.create!(account: workspace, user: user, role: 'admin')
    user
  end
  let(:headers) do
    token = OmniJwtTestHelper.build_token('sub' => 'sub-s4', 'email' => admin.email, 'omni_roles' => ['omni_admin'])
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
  end
  let(:body_component) { { 'type' => 'BODY', 'text' => 'Hi {{1}}' } }
  let!(:config) { channel_with([body_component]) }

  def channel_with(components, phone: '+201200000901', tag: 's4')
    channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => "pn-#{tag}", 'business_account_id' => "waba-#{tag}",
                         'app_secret' => 's' }
    )
    channel.update_columns(
      message_templates: [{ 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
                            'components' => components }],
      phone_number_health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN' }
    )
    inbox = Inbox.create!(account: workspace, name: "WA #{tag}", channel: channel)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag,
                                brand_label: tag, connection_status: 'connected')
  end

  def campaign(name:, status: 'paused', **attrs)
    Omni::Campaign.create!(
      account: workspace, channel_config: config, inbox: config.inbox, creator: admin, name: name, status: status,
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, **attrs
    )
  end

  def create_payload(cfg, **extra)
    upload = Omni::CampaignAudienceUpload.create!(
      account: workspace, channel_config: cfg, file_name: 'list.csv', columns: %w[phone name],
      rows: [['+201200000902', Omni::PhoneHmac.for_phone('+201200000902'), ['Nadia']]],
      row_count: 1, valid_count: 1, skipped: {}, expires_at: 1.hour.from_now
    )
    { idempotency_key: SecureRandom.uuid, name: 'S4', channel_id: cfg.id, template_name: 'promo', language: 'en_US',
      audience_upload_id: upload.id }.merge(extra)
  end

  def listed_channel
    get '/api/omni/v1/channels', params: { kind: 'whatsapp_cloud' }, headers: headers
    response.parsed_body['channels'].find { |item| item['id'] == config.id }
  end

  describe 'restriction' do
    it 'is absent for a number Meta did not restrict, and the number is masked' do
      expect(listed_channel).to include('restriction' => nil, 'phone_masked' => Omni::PhoneHmac.mask('+201200000901'))
    end

    it 'offers the confirmation for a restriction without an end date' do
      config.update!(restriction_reason: 'account_restricted', restricted_at: Time.current)

      expect(listed_channel['restriction']).to eq(
        'reason' => 'account_restricted', 'until' => nil, 'active' => true, 'confirmable' => true
      )
    end

    it 'never offers it while the end date is in the future' do
      config.update!(restriction_reason: 'account_restricted', restricted_at: Time.current, restricted_until: 2.days.from_now,
                     utility_restricted_at: Time.current)

      expect(listed_channel['restriction']).to include('active' => true, 'confirmable' => false)
      expect(listed_channel['restriction']['until']).to be_present
    end

    it 'does not hold a marketing campaign for a utility restriction' do
      config.update!(utility_restricted_at: Time.current)
      camp = campaign(name: 'Marketing', pause_reason: 'template_not_approved')

      get "/api/omni/v1/campaigns/#{camp.id}", headers: headers

      expect(response.parsed_body['restriction']).to be_nil
      expect(listed_channel['restriction']).to include('reason' => 'utility_restricted', 'confirmable' => true)
    end

    it 'tells a paused campaign about it, and resume answers with a stable code' do
      config.update!(restriction_reason: 'account_restricted', restricted_at: Time.current)
      camp = campaign(name: 'Held', pause_reason: 'account_restricted')

      get '/api/omni/v1/campaigns', headers: headers
      expect(response.parsed_body['data'].first['restriction']).to include('confirmable' => true)

      post "/api/omni/v1/campaigns/#{camp.id}/resume", headers: headers
      expect(response).to have_http_status(:conflict)
      expect(response.parsed_body).to include('error' => 'conflict', 'code' => 'account_restricted')
    end
  end

  describe 'list' do
    let!(:sale) { campaign(name: '100% sale', status: 'scheduled', scheduled_at: 1.day.from_now) }
    let!(:winter) { campaign(name: 'Winter news', status: 'completed') }

    def names(**params)
      get '/api/omni/v1/campaigns', params: params, headers: headers
      response.parsed_body['data'].pluck('name')
    end

    it 'answers the scheduled time' do
      get '/api/omni/v1/campaigns', params: { status: 'scheduled' }, headers: headers
      expect(response.parsed_body['data'].first['scheduled_at']).to eq(sale.reload.scheduled_at.iso8601)
    end

    it 'filters on the server, with the total of the filtered set' do
      expect(names(q: 'WINTER')).to eq(['Winter news'])
      expect(response.parsed_body['pagination']).to include('total' => 1, 'totalPages' => 1)
      expect(names(status: 'completed')).to eq([winter.name])
    end

    it 'treats LIKE characters as text and ignores an unknown status' do
      expect(names(q: '%')).to eq(['100% sale'])
      expect(names(q: '_')).to be_empty
      expect(names(status: 'nonsense').size).to eq(2)
    end
  end

  describe 'create' do
    def create(cfg, **extra)
      post '/api/omni/v1/campaigns', params: create_payload(cfg, **extra), headers: headers, as: :json
      response.parsed_body
    end

    def refused(components, static_params, tag:)
      cfg = channel_with([body_component, *components], phone: "+2010000009#{tag}", tag: "t#{tag}")
      create(cfg, static_params: static_params)['code']
    end

    let(:image_header) { { 'type' => 'HEADER', 'format' => 'IMAGE' } }
    let(:url_button) do
      { 'type' => 'BUTTONS', 'buttons' => [{ 'type' => 'URL', 'text' => 'Open', 'url' => 'https://example.test/{{1}}' }] }
    end

    it 'keeps the message and adds a code' do
      expect(create(config, template_name: 'gone')).to include(
        'error' => 'unprocessable_entity', 'code' => 'template_not_found', 'message' => 'Template not found on this channel'
      )
    end

    it 'refuses a campaign that Meta would reject for its header or button' do
      expect(refused([image_header], {}, tag: '11')).to eq('template_param_missing')
      expect(refused([image_header], { header_media_url: 'http://example.test/a.png' }, tag: '12')).to eq('template_param_invalid')
      expect(refused([url_button], {}, tag: '13')).to eq('template_param_missing')
      expect(refused([], { button_url_param: 'x' }, tag: '14')).to eq('template_param_unexpected')
      expect(refused([{ 'type' => 'HEADER', 'format' => 'LOCATION' }], {}, tag: '15')).to eq('template_unsupported')
      expect(refused([{ 'type' => 'BUTTONS', 'buttons' => [{ 'type' => 'COPY_CODE' }] }], {}, tag: '16'))
        .to eq('template_unsupported')
      expect(Omni::Campaign.count).to eq(0)
    end

    it 'takes a complete header and button' do
      cfg = channel_with([body_component, image_header, url_button], phone: '+201200000917', tag: 't17')
      create(cfg, static_params: { header_media_url: 'https://example.test/a.png', button_url_param: 'abc', button_index: 0 })

      expect(response).to have_http_status(:created)
    end
  end

  describe 'a row with an empty value' do
    it 'is skipped, not sent with a parameter missing' do
      Omni::WorkspaceSetting.create!(account: workspace, campaign_require_consent: false)
      payload = create_payload(config)
      Omni::CampaignAudienceUpload.find(payload[:audience_upload_id]).update!(
        rows: [['+201200000904', Omni::PhoneHmac.for_phone('+201200000904'), ['Nadia']],
               ['+201200000905', Omni::PhoneHmac.for_phone('+201200000905'), ['']],
               ['+201200000906', Omni::PhoneHmac.for_phone('+201200000906'), []]]
      )

      post '/api/omni/v1/campaigns', params: payload, headers: headers, as: :json

      campaign = Omni::Campaign.find(response.parsed_body['id'])
      expect([campaign.audience_rows, campaign.skipped['param_invalid']]).to eq([1, 2])
    end
  end

  describe 'consent declared with a file' do
    let(:number) { '+201200000911' }
    let(:hmac) { Omni::PhoneHmac.for_phone(number) }
    let(:consents) { Omni::MarketingConsent.for_account(workspace.id).where(phone_hmac: hmac) }

    def upload_file(source = nil)
      tempfile = Tempfile.new(['aud', '.csv'])
      tempfile.write("phone,name\n#{number},Nadia\n")
      tempfile.close
      params = { file: Rack::Test::UploadedFile.new(tempfile.path, 'text/csv', original_filename: 'list.csv'), channel_id: config.id }
      params[:consent] = { source: source }.to_json if source
      post '/api/omni/v1/campaigns/audience-uploads', params: params, headers: headers
      response.parsed_body
    end

    def create_from(upload)
      post '/api/omni/v1/campaigns', headers: headers, as: :json, params: {
        idempotency_key: SecureRandom.uuid, name: 'C', channel_id: config.id, template_name: 'promo', language: 'en_US',
        audience_upload_id: upload['id']
      }
      Omni::Campaign.find(response.parsed_body['id'])
    end

    it 'records nothing at upload, and the declaration when the campaign is made' do
      upload = upload_file('shop_form')
      expect([upload['valid_count'], consents.count]).to eq([1, 0])

      expect(create_from(upload).audience_rows).to eq(1)
      expect(consents.pluck(:source)).to eq(['shop_form'])
    end

    it 'counts a withdrawn or changed declaration: only the last checked file speaks' do
      upload_file('wrong_source')
      without = upload_file
      expect([without['valid_count'], without['skipped']['no_consent']]).to eq([0, 1])
      create_from(without)
      expect(consents.count).to eq(0)

      create_from(upload_file('right_source'))
      expect(consents.pluck(:source)).to eq(['right_source'])
    end

    it 'records nothing for a number that opted out after the upload' do
      upload = upload_file('shop_form')
      Omni::CampaignOptOut.create!(account: workspace, phone_hmac: hmac, source: 'keyword')

      expect(create_from(upload).skipped['opted_out']).to eq(1)
      expect(consents.count).to eq(0)
    end

    it 'does not bring back a consent withdrawn after the upload' do
      upload = upload_file('shop_form')
      Omni::MarketingConsent.create!(account: workspace, phone_hmac: hmac, category: 'MARKETING', source: 'web_form',
                                     given_at: 1.day.ago, withdrawn_at: Time.current)

      expect(create_from(upload).skipped['no_consent']).to eq(1)
      expect(consents.active.count).to eq(0)
    end

    it 'leaves a consent from another source as it was, and says why rows were skipped' do
      Omni::MarketingConsent.create!(account: workspace, phone_hmac: hmac, category: 'MARKETING', source: 'web_form',
                                     given_at: 1.day.ago)

      create_from(upload_file('shop_form'))

      expect(consents.pluck(:source)).to eq(['web_form'])
      expect(response.parsed_body['skipped']).to include('no_consent' => 0)
    end
  end

  describe 'what reaches Meta' do
    def sent_components(template_components, variables:, format: 'positional', static_params: {})
      camp = campaign(name: 'Send', status: 'running', parameter_format: format, static_params: static_params,
                      template_snapshot: { 'components' => template_components })
      recipient = Omni::CampaignRecipient.new(id: 1, phone_e164: '+201200000903')
      Omni::WhatsappCloudSendAdapter.new.send(:build_payload, recipient, camp, variables).dig(:template, :components)
    end

    it 'sends only as many parameters as the template has' do
      expect(sent_components([{ 'type' => 'BODY', 'text' => 'Hi' }], variables: %w[Nadia extra])).to eq([])
      expect(sent_components([body_component], variables: %w[Nadia extra]))
        .to eq([{ type: 'body', parameters: [{ type: 'text', text: 'Nadia' }] }])
    end

    it 'names the header parameter of a named template' do
      components = [{ 'type' => 'HEADER', 'format' => 'TEXT', 'text' => 'Hi {{shop}}' }]

      expect(sent_components(components, variables: [], format: 'named', static_params: { 'header_text' => 'Acme' }))
        .to eq([{ type: 'header', parameters: [{ type: 'text', parameter_name: 'shop', text: 'Acme' }] }])
    end
  end
end
