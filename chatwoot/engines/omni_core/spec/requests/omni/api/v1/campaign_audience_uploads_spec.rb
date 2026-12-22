# frozen_string_literal: true

require 'tempfile'
require 'benchmark'
require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Campaign audience uploads & expiry', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Audience WS A') }
  let!(:workspace_b) { Account.create!(name: 'Audience WS B') }
  let(:fixtures_dir) { File.expand_path('../../../../fixtures/files', __dir__) }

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
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-aud', 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  def csv_upload(content, filename: 'audience.csv')
    tmp = Tempfile.new(['aud', File.extname(filename)], binmode: true)
    tmp.write(content)
    tmp.flush
    tmp.rewind
    Rack::Test::UploadedFile.new(tmp.path, 'text/csv', true, original_filename: filename)
  end

  it 'enforces admin RBAC and workspace isolation' do
    _agent, agent_h = provision_user(workspace: workspace_a, role: 'agent', email: 'aud.ag@demo.local', sub: 'sub-aud-ag')
    _sup, sup_h = provision_user(workspace: workspace_a, role: 'supervisor', email: 'aud.sup@demo.local', sub: 'sub-aud-sup')
    _admin_b, admin_b_h = provision_user(workspace: workspace_b, role: 'admin', email: 'aud.b@demo.local', sub: 'sub-aud-b')
    cfg_a = create_wa_channel(workspace_a, phone: '+201200004101', pn_id: 'pn-aud-a', tag: 'aud_a')

    file = csv_upload("phone,name\n+201200000001,Demo\n")
    post '/api/omni/v1/campaigns/audience-uploads', params: { file: file, channel_id: cfg_a.id }, headers: agent_h
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/campaigns/audience-uploads', params: { file: file, channel_id: cfg_a.id }, headers: sup_h
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/campaigns/audience-uploads', params: { file: file, channel_id: cfg_a.id }, headers: admin_b_h
    expect(response).to have_http_status(:not_found)
  end

  it 'returns the mapped 422 error keys for invalid uploads' do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'aud.err@demo.local', sub: 'sub-aud-err')
    cfg = create_wa_channel(workspace_a, phone: '+201200004102', pn_id: 'pn-aud-err', tag: 'aud_err')

    cases = [
      [csv_upload("phone,name\n+201200000001,A\n", filename: 'list.txt'), 'only_csv'],
      [csv_upload("phone,name\n+201200000001,A\n", filename: "#{'a' * 20} #{'b' * 16}.csv"), 'file_name_too_long'],
      [csv_upload("phone,name\n+201200000001,A\n", filename: 'bad name.csv'), 'file_name_special_chars'],
      [Rack::Test::UploadedFile.new(File.join(fixtures_dir, 'campaign_fake_rtf.csv'), 'text/csv', true,
                                    original_filename: 'fake_rtf.csv'), 'not_plain_csv'],
      [csv_upload('', filename: 'empty.csv'), 'empty_file'],
      [csv_upload("email,name\na@demo.local,Alice\n", filename: 'no_phone.csv'), 'missing_phone_column']
    ]

    cases.each do |upload, expected_key|
      post '/api/omni/v1/campaigns/audience-uploads', params: { file: upload, channel_id: cfg.id }, headers: admin_h
      expect(response).to have_http_status(:unprocessable_entity), expected_key
      expect(response.parsed_body['error']).to eq(expected_key)
    end
  end

  it 'records consent, skips opted-out/no-consent/duplicate/invalid/param-invalid rows, encrypts storage, and masks audit' do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'aud.ok@demo.local', sub: 'sub-aud-ok')
    cfg = create_wa_channel(workspace_a, phone: '+201200004103', pn_id: 'pn-aud-ok', tag: 'aud_ok')
    Omni::CampaignOptOut.create!(account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone('+201200000003'), source: 'keyword')

    content = [
      'phone,name',
      '+201200000001,Nadia Demo',
      '+201200000001,Duplicate Row',
      '+201200000003,Opted Out Person',
      'bad-number,Invalid Row',
      "+201200000004,\"bad\tparam\""
    ].join("\n")

    # Without consent object and campaign_require_consent=true -> valid non-opted-out row skipped as no_consent.
    post '/api/omni/v1/campaigns/audience-uploads',
         params: { file: csv_upload(content, filename: 'no_consent.csv'), channel_id: cfg.id }, headers: admin_h
    expect(response).to have_http_status(:created)
    expect(response.parsed_body['valid_count']).to eq(0)
    expect(response.parsed_body['skipped']).to include(
      'no_consent' => 1, 'duplicate' => 1, 'opted_out' => 1, 'invalid' => 1, 'param_invalid' => 1
    )

    # With consent object -> records consent for valid non-opted-out row only; opted-out never gets consent.
    consent = { source: 'web_form', wording: 'Agreed to updates', evidence_ref: 'form-42', given_at: '2026-12-20T10:00:00Z' }
    post '/api/omni/v1/campaigns/audience-uploads',
         params: { file: csv_upload(content, filename: 'with_consent.csv'), channel_id: cfg.id, consent: consent.to_json },
         headers: admin_h
    expect(response).to have_http_status(:created)
    body = response.parsed_body
    expect(body).to include('file_name' => 'with_consent.csv', 'columns' => %w[phone name], 'row_count' => 5, 'valid_count' => 1)
    expect(body['first_row']['phone_masked']).to include('••••')
    expect(body['first_row']['phone_masked']).not_to include('000000')
    expect(body['first_row']['values']).to eq(['Nadia Demo'])

    stored = Omni::CampaignAudienceUpload.find(body['id'])
    expect(stored.read_attribute(:encrypted_rows)).not_to include('+201200000001')
    expect(stored.read_attribute(:encrypted_first_row_preview)).not_to include('Nadia Demo')

    expect(Omni::MarketingConsent.for_account(workspace_a.id).active
             .where(phone_hmac: Omni::PhoneHmac.for_phone('+201200000001'))).to exist
    expect(Omni::MarketingConsent.for_account(workspace_a.id)
             .where(phone_hmac: Omni::PhoneHmac.for_phone('+201200000003'))).not_to exist

    audit = Omni::AuditLog.where(account_id: workspace_a.id, action: 'campaign.audience_uploaded').order(:id).last
    expect(audit.metadata.to_json).not_to include('201200000001')
    expect(audit.metadata.to_json).not_to include('Nadia Demo')
    expect(audit.metadata['file_name']).to eq('with_consent.csv')
  end

  it 'leaves no consent rows when the file is rejected after a batch was written' do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'aud.tx@demo.local', sub: 'sub-aud-tx')
    cfg = create_wa_channel(workspace_a, phone: '+201200004106', pn_id: 'pn-aud-tx', tag: 'aud_tx')
    stub_const('Omni::CampaignAudienceService::BATCH_SIZE', 1)
    stub_const('Omni::CampaignCsvParser::MAX_ROWS', 2)
    content = "phone\n+201200000001\n+201200000002\n+201200000003\n"

    post '/api/omni/v1/campaigns/audience-uploads',
         params: { file: csv_upload(content), channel_id: cfg.id, consent: { source: 'web_form' }.to_json }, headers: admin_h

    expect(response).to have_http_status(:unprocessable_entity)
    expect(Omni::MarketingConsent.for_account(workspace_a.id)).to be_empty
  end

  it 'accepts consent as multipart fields, and ignores a consent older than the withdrawal' do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'aud.cn@demo.local', sub: 'sub-aud-cn')
    cfg = create_wa_channel(workspace_a, phone: '+201200004107', pn_id: 'pn-aud-cn', tag: 'aud_cn')
    Omni::MarketingConsent.create!(
      account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone('+201200000001'), category: 'MARKETING',
      source: 'web_form', given_at: 10.days.ago, withdrawn_at: 2.days.ago
    )
    upload = lambda do |given_at|
      post '/api/omni/v1/campaigns/audience-uploads',
           params: { file: csv_upload("phone\n+201200000001\n"), channel_id: cfg.id,
                     consent: { source: 'web_form', given_at: given_at.utc.iso8601 } },
           headers: admin_h
      expect(response).to have_http_status(:created)
      response.parsed_body['valid_count']
    end

    expect(upload.call(5.days.ago)).to eq(0)
    expect(upload.call(1.day.ago)).to eq(1)
  end

  it 'refuses a future consent date, and never reactivates a withdrawal without a date' do
    _admin, admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'aud.fd@demo.local', sub: 'sub-aud-fd')
    cfg = create_wa_channel(workspace_a, phone: '+201200004109', pn_id: 'pn-aud-fd', tag: 'aud_fd')
    Omni::MarketingConsent.create!(
      account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone('+201200000001'), category: 'MARKETING',
      source: 'web_form', given_at: 10.days.ago, withdrawn_at: 2.days.ago
    )
    upload = lambda do |consent|
      post '/api/omni/v1/campaigns/audience-uploads',
           params: { file: csv_upload("phone\n+201200000001\n"), channel_id: cfg.id, consent: consent }, headers: admin_h
      response.parsed_body
    end

    expect(upload.call({ source: 'web_form', given_at: 1.day.from_now.utc.iso8601 })['error']).to eq('invalid_consent')
    expect(response).to have_http_status(:unprocessable_entity)
    expect(upload.call({ source: 'web_form' })['valid_count']).to eq(0)
  end

  it 'throttles the upload path with or without a format suffix' do
    ['', '/', '.json'].each do |suffix|
      expect(Omni::RackAttack::CAMPAIGN_AUDIENCE_UPLOAD_PATTERN).to match("/api/omni/v1/campaigns/audience-uploads#{suffix}")
    end
  end

  it 'lets a channel with campaigns be deleted' do
    cfg = create_wa_channel(workspace_a, phone: '+201200004108', pn_id: 'pn-aud-del', tag: 'aud_del')
    campaign = Omni::Campaign.create!(
      account: workspace_a, channel_config: cfg, inbox: cfg.inbox, name: 'Old', template_name: 'promo',
      template_language: 'en_US', template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'completed'
    )

    allow_any_instance_of(Whatsapp::WebhookTeardownService).to receive(:perform) # no calls to Meta

    Omni::ChannelProvisioner.new(account: workspace_a).destroy!(config: cfg)

    expect(Omni::Campaign.where(id: campaign.id)).to be_empty
  end

  it 'stops a running campaign with its channel or inbox, and keeps opt-outs and consents' do
    allow_any_instance_of(Whatsapp::WebhookTeardownService).to receive(:perform) # no calls to Meta
    hmac = Omni::PhoneHmac.for_phone('+201200000001')
    consent = Omni::MarketingConsent.create!(
      account: workspace_a, phone_hmac: hmac, category: 'MARKETING', source: 'web_form', given_at: 1.day.ago
    )
    deletions = {
      channel: ->(cfg) { Omni::ChannelProvisioner.new(account: workspace_a).destroy!(config: cfg) },
      inbox: ->(cfg) { cfg.inbox.destroy! }
    }

    deletions.each_with_index do |(kind, delete), index|
      cfg = create_wa_channel(workspace_a, phone: "+20120000411#{index}", pn_id: "pn-del-#{index}", tag: "del_#{index}")
      campaign = Omni::Campaign.create!(
        account: workspace_a, channel_config: cfg, inbox: cfg.inbox, name: 'Now', template_name: 'promo',
        template_language: 'en_US', template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running'
      )
      recipient = Omni::CampaignRecipient.create!(campaign: campaign, account: workspace_a, phone_hmac: hmac, status: 'pending')
      opt_out = Omni::CampaignOptOut.create!(
        account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone("+20120000050#{index}"), source: 'keyword', inbox: cfg.inbox
      )

      delete.call(cfg)

      expect(Omni::Campaign.where(id: campaign.id)).to be_empty, kind.to_s
      expect(Omni::CampaignRecipient.where(id: recipient.id)).to be_empty, kind.to_s
      expect(opt_out.reload.inbox_id).to be_nil
      expect(consent.reload.withdrawn_at).to be_nil
    end
  end

  it 'batches opt-out queries and purges only expired uploads while preserving consents and opt-outs' do
    admin, _admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'aud.bat@demo.local', sub: 'sub-aud-bat')
    cfg = create_wa_channel(workspace_a, phone: '+201200004104', pn_id: 'pn-aud-bat', tag: 'aud_bat')
    Omni::WorkspaceSetting.create!(account: workspace_a, campaign_require_consent: false)

    lines = ['phone,name'] + (1..200).map { |i| "+2012#{i.to_s.rjust(8, '0')},User #{i}" }
    opt_out_queries = 0
    callback = lambda do |_name, _start, _finish, _id, payload|
      opt_out_queries += 1 if payload[:sql].include?('campaign_opt_outs') && payload[:sql].start_with?('SELECT')
    end
    tmp = Tempfile.new(['batch', '.csv'])
    tmp.write(lines.join("\n"))
    tmp.flush

    ActiveSupport::Notifications.subscribed(callback, 'sql.active_record') do
      Omni::CampaignAudienceService.new(
        account: workspace_a, user: admin, channel_config: cfg,
        file: Rack::Test::UploadedFile.new(tmp.path, 'text/csv', true, original_filename: 'batch200.csv')
      ).call
    end
    expect(opt_out_queries).to eq(1)

    expired = Omni::CampaignAudienceUpload.order(:id).last
    expired.update_column(:expires_at, 2.hours.ago)
    fresh = Omni::CampaignAudienceUpload.create!(
      account: workspace_a, channel_config: cfg, file_name: 'fresh.csv', expires_at: 10.hours.from_now
    )
    consent = Omni::MarketingConsent.create!(
      account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone('+201200000501'),
      category: 'MARKETING', source: 'web_form', given_at: 40.days.ago
    )
    opt_out = Omni::CampaignOptOut.create!(
      account: workspace_a, phone_hmac: Omni::PhoneHmac.for_phone('+201200000502'), source: 'keyword'
    )

    Omni::PurgeExpiredCampaignUploadsJob.perform_now
    expect(Omni::CampaignAudienceUpload.where(id: expired.id)).not_to exist
    expect(Omni::CampaignAudienceUpload.where(id: fresh.id)).to exist
    expect(Omni::MarketingConsent.where(id: consent.id)).to exist
    expect(Omni::CampaignOptOut.where(id: opt_out.id)).to exist

    cron = Omni::CronSchedule.schedule_hash[Omni::CronSchedule::PURGE_CAMPAIGN_UPLOADS_JOB_NAME]
    expect(cron).to include('cron' => '0 * * * *', 'class' => 'Omni::PurgeExpiredCampaignUploadsJob')
    expect(Rack::Attack.throttles.keys).to include('omni/campaigns/audience_uploads/user')
  end

  it 'imports 100,000 generated rows in under 60 seconds' do
    admin, _admin_h = provision_user(workspace: workspace_a, role: 'admin', email: 'aud.100k@demo.local', sub: 'sub-aud-100k')
    cfg = create_wa_channel(workspace_a, phone: '+201200004105', pn_id: 'pn-aud-100k', tag: 'aud_100k')
    Omni::WorkspaceSetting.create!(account: workspace_a, campaign_require_consent: false)

    tmp = Tempfile.new(['hundred_k', '.csv'])
    tmp.write("phone,name\n")
    100_000.times { |i| tmp.write("+2012#{i.to_s.rjust(8, '0')},User #{i}\n") }
    tmp.flush

    result = nil
    elapsed = Benchmark.realtime do
      result = Omni::CampaignAudienceService.new(
        account: workspace_a, user: admin, channel_config: cfg,
        file: Rack::Test::UploadedFile.new(tmp.path, 'text/csv', true, original_filename: 'bulk_100k.csv')
      ).call
    end

    expect(result[:row_count]).to eq(100_000)
    expect(result[:valid_count]).to eq(100_000)
    expect(elapsed).to be < 60.0
  end
end
