# frozen_string_literal: true

require 'tempfile'
require_relative '../../omni_spec_helper'

RSpec.describe 'Phase 9 S3.9 — file_too_large and CSAT category alert' do
  it 'returns file_too_large when a CSV file exceeds 20 MB' do
    tmp = Tempfile.new(['big', '.csv'])
    tmp.write("phone,name\n+201200000001,Demo\n")
    tmp.flush
    allow(File).to receive(:size).with(tmp.path).and_return(Omni::CampaignCsvParser::MAX_BYTES + 1)

    expect do
      Omni::CampaignCsvParser.stream(path: tmp.path, original_filename: 'big.csv') { |_r| nil }
    end.to raise_error(Omni::CampaignCsvParser::Error) { |err| expect(err.error_key).to eq('file_too_large') }
  ensure
    tmp&.close!
  end

  it 'alerts admins without automatic changes when Meta recategorizes a CSAT template away from UTILITY' do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow(Omni::WhatsappTemplateSyncJob).to receive(:perform_later)

    account = Account.create!(name: 'CSAT Alert WS')
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: '+201200005901', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => 'pn-csat-1', 'business_account_id' => 'waba-csat', 'app_secret' => 's' }
    )
    inbox = Inbox.create!(account: account, name: 'WA CSAT', channel: channel,
                          csat_config: { 'template' => { 'name' => 'survey_csat' } })
    cfg = Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud',
                                      tag: 'csat_1', brand_label: 'csat_1')

    expect(Rails.logger).to receive(:warn).with(/survey_csat/).once
    Omni::WhatsappAccountEventHandler.handle_change!(
      waba_id: 'waba-csat',
      change: {
        'field' => 'template_category_update',
        'value' => { 'message_template_name' => 'survey_csat', 'previous_category' => 'UTILITY', 'new_category' => 'MARKETING' }
      }
    )

    alert = Omni::AuditLog.where(account_id: account.id, action: 'whatsapp.csat_template_recategorized_alert').last
    expect(alert).to be_present
    expect(alert.metadata).to include('template_name' => 'survey_csat', 'new_category' => 'MARKETING', 'severity' => 'warning')
    expect(inbox.reload.csat_config.dig('template', 'name')).to eq('survey_csat')

    # Non-CSAT template does not emit a CSAT alert.
    Omni::WhatsappAccountEventHandler.handle_change!(
      waba_id: 'waba-csat',
      change: {
        'field' => 'template_category_update',
        'value' => { 'message_template_name' => 'other_promo', 'previous_category' => 'UTILITY', 'new_category' => 'MARKETING' }
      }
    )
    expect(Omni::AuditLog.where(account_id: account.id, action: 'whatsapp.csat_template_recategorized_alert').count).to eq(1)
    expect(cfg.reload.connection_status).to eq('connected')
  end
end
