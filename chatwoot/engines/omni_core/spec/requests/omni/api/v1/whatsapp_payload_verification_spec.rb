# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'WhatsApp webhooks — every identity in a payload must be signed for', type: :request do
  let!(:account_a) { Account.create!(name: 'Verify WS A') }
  let!(:account_b) { Account.create!(name: 'Verify WS B') }

  before do
    InstallationConfig.where(name: 'WHATSAPP_APP_SECRET').delete_all
    GlobalConfig.clear_cache
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow(Webhooks::WhatsappEventsJob).to receive(:perform_later)
    create_wa(account_a, phone: '+201200006101', pn_id: 'pn-pv-a1', waba_id: 'waba-pv-a', secret: 'secret-a')
    create_wa(account_a, phone: '+201200006102', pn_id: 'pn-pv-a2', waba_id: 'waba-pv-a', secret: 'secret-a')
    create_wa(account_b, phone: '+201200006201', pn_id: 'pn-pv-b1', waba_id: 'waba-pv-b', secret: 'secret-b')
  end

  def create_wa(account, phone:, pn_id:, waba_id:, secret:)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => waba_id, 'app_secret' => secret }
    )
    Inbox.create!(account: account, name: "WA #{pn_id}", channel: ch)
    ch
  end

  def message_change(phone, pn_id)
    { field: 'messages', value: { metadata: { display_phone_number: phone, phone_number_id: pn_id }, statuses: [] } }
  end

  def account_change
    { field: 'account_update', value: { event: 'ACCOUNT_RESTRICTION' } }
  end

  def post_signed(entry, secret: 'secret-a', path: '/webhooks/whatsapp')
    body = { object: 'whatsapp_business_account', entry: entry }.to_json
    headers = { 'CONTENT_TYPE' => 'application/json' }
    headers['X-Hub-Signature-256'] = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', secret, body)}" if secret
    post path, params: body, headers: headers
  end

  def expect_refused
    expect(response).to have_http_status(:unauthorized)
    expect(Webhooks::WhatsappEventsJob).not_to have_received(:perform_later)
  end

  it 'accepts several numbers of one app in one payload' do
    post_signed([{ id: 'waba-pv-a', changes: [message_change('201200006101', 'pn-pv-a1'),
                                              message_change('201200006102', 'pn-pv-a2')] }])
    expect(response).to have_http_status(:ok)
  end

  it "verifies a message by its number even when the stored business account id is another channel's" do
    post_signed([{ id: 'waba-pv-b', changes: [message_change('201200006101', 'pn-pv-a1')] }])
    expect(response).to have_http_status(:ok)
  end

  it "refuses a later change that names another workspace's number" do
    post_signed([{ id: 'waba-pv-a', changes: [message_change('201200006101', 'pn-pv-a1'),
                                              message_change('201200006201', 'pn-pv-b1')] }])
    expect_refused
  end

  it "refuses another workspace's account event behind an owned number" do
    post_signed([{ id: 'waba-pv-a', changes: [message_change('201200006101', 'pn-pv-a1')] },
                 { id: 'waba-pv-b', changes: [account_change] }],
                path: '/webhooks/whatsapp/+201200006101')
    expect_refused
  end

  it 'routes an account event without a business account id to no channel' do
    post_signed([{ changes: [account_change] }], path: '/webhooks/whatsapp/+201200006101')

    expect(response).to have_http_status(:ok)
    expect(Webhooks::WhatsappEventsJob).to have_received(:perform_later).with(hash_including('omni_verified_channel_ids' => []))
  end

  it 'processes a connected number that travels with an unknown one, and drops the unknown one' do
    job_params = nil
    allow(Webhooks::WhatsappEventsJob).to receive(:perform_later) { |arg| job_params = arg }
    post_signed([{ id: 'waba-unknown', changes: [account_change] },
                 { id: 'waba-pv-a', changes: [message_change('201200009999', 'pn-unknown'),
                                              message_change('201200006101', 'pn-pv-a1')] }])
    expect(response).to have_http_status(:ok)

    service = instance_double(Whatsapp::IncomingMessageWhatsappCloudService, perform: nil)
    allow(Whatsapp::IncomingMessageWhatsappCloudService).to receive(:new).and_return(service)
    expect(Omni::AuditLog).not_to receive(:record!)
    Webhooks::WhatsappEventsJob.perform_now(job_params)

    expect(Whatsapp::IncomingMessageWhatsappCloudService).to have_received(:new)
      .with(hash_including(inbox: Channel::Whatsapp.find_by!(phone_number: '+201200006101').inbox)).once
  end

  it "refuses two connected numbers when only one workspace's secret signed" do
    post_signed([{ changes: [message_change('201200006101', 'pn-pv-a1'), message_change('201200006201', 'pn-pv-b1')] }],
                secret: 'secret-b')
    expect_refused
  end

  it 'refuses a batch larger than Meta sends, before looking any of it up' do
    changes = Array.new(1001) { message_change('201200009999', 'pn-unknown') }
    post_signed([{ changes: changes }], path: '/webhooks/whatsapp/+201200006101')
    expect_refused
  end

  it 'answers a payload of unknown numbers only as before: by the URL channel secret, else 401' do
    unknown = [{ id: 'waba-unknown', changes: [message_change('201200009999', 'pn-unknown')] }]

    post_signed(unknown)
    expect_refused

    post_signed(unknown, path: '/webhooks/whatsapp/+201200006101')
    expect(response).to have_http_status(:ok)
  end

  it 'limits account events on a shared business account id to the channels that signed' do
    other = create_wa(account_b, phone: '+201200006202', pn_id: 'pn-pv-b2', waba_id: 'waba-pv-a', secret: 'secret-b')
    post_signed([{ id: 'waba-pv-a', changes: [account_change] }])

    expect(response).to have_http_status(:ok)
    expect(Webhooks::WhatsappEventsJob).to have_received(:perform_later) do |job_params|
      expect(job_params['omni_verified_channel_ids']).to be_present
      expect(job_params['omni_verified_channel_ids']).not_to include(other.id)
    end
  end

  it 'refuses unsigned account events and cloud numbers sent through a 360dialog URL' do
    dialog = create(:channel_whatsapp, provider: 'default', sync_templates: false, validate_provider_config: false)
    path = "/webhooks/whatsapp/#{dialog.phone_number}?webhook_token=#{dialog.provider_config['webhook_token']}"

    post_signed([{ id: 'waba-pv-b', changes: [account_change] }], secret: nil, path: path)
    expect_refused

    post_signed([{ changes: [{ field: 'messages', value: {} }, message_change('201200006201', 'pn-pv-b1')] }],
                secret: nil, path: path)
    expect_refused
  end

  # Review 2026-12-26, A4 (Chatwoot #16886): the address of a request is not signed, but wins over the body in `params`.
  describe 'a truly signed body sent again with the entry of another company in the address' do
    let(:entry) { [customer_message('waba-pv-a', '201200006101', 'pn-pv-a1')] }
    let(:foreign) do
      { object: 'whatsapp_business_account', phone_number: '+201200006201', omni_verified_channel_ids: ['1'],
        entry: [customer_message('waba-pv-b', '201200006201', 'pn-pv-b1')] }
    end

    def customer_message(waba_id, phone, pn_id)
      value = { metadata: { display_phone_number: phone, phone_number_id: pn_id },
                messages: [{ from: '201200009001', id: "wamid.#{pn_id}" }] }
      { id: waba_id, changes: [{ field: 'messages', value: value }] }
    end

    it 'handles the body and nothing of the address' do
      with_modified_env(WHATSAPP_APP_SECRET: 'installation-secret') do
        post_signed(entry, secret: 'installation-secret', path: "/webhooks/whatsapp?#{Rack::Utils.build_nested_query(foreign)}")
      end

      expect(response).to have_http_status(:ok)
      expect(Webhooks::WhatsappEventsJob).to have_received(:perform_later).with(
        { 'object' => 'whatsapp_business_account', 'entry' => entry.map(&:deep_stringify_keys), 'phone_number' => nil }
      )
    end

    it 'does not take the company to check from the address either' do
      post_signed([{ id: 'waba-pv-b', changes: [message_change('201200006201', 'pn-pv-b1')] }],
                  path: "/webhooks/whatsapp?#{Rack::Utils.build_nested_query(entry: entry)}")
      expect_refused
    end
  end
end
