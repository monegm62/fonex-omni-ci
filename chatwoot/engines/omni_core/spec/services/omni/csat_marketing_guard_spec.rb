# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe CsatSurveyService do
  let(:account) { create(:account) }
  let(:channel) do
    create(:channel_whatsapp, account: account, provider: 'whatsapp_cloud', sync_templates: false, validate_provider_config: false)
  end
  let(:inbox) { channel.inbox }
  let(:contact) { create(:contact, account: account) }
  let(:contact_inbox) { create(:contact_inbox, contact: contact, inbox: inbox, source_id: '201200006401') }
  let(:conversation) do
    create(:conversation, contact_inbox: contact_inbox, inbox: inbox, account: account, status: :resolved)
  end
  let(:provider) { instance_double(Whatsapp::Providers::WhatsappCloudService) }

  before do
    allow(Whatsapp::Providers::WhatsappCloudService).to receive(:new).and_return(provider)
    allow(provider).to receive_messages(get_template_status: { success: true, template: { status: 'APPROVED' } },
                                        send_template: 'wamid.csat')
    channel.update_column(:message_templates, [{ 'name' => 'survey', 'language' => 'en', 'category' => 'MARKETING' }])
    inbox.update!(csat_survey_enabled: true, csat_config: { 'template' => { 'name' => 'survey', 'language' => 'en' } })
  end

  it 'does not send a marketing CSAT template to an opted-out number' do
    Omni::CampaignOptOut.create!(account: account, phone_hmac: Omni::PhoneHmac.for_phone('201200006401'), source: 'keyword')

    described_class.new(conversation: conversation).perform

    expect(provider).not_to have_received(:send_template)
    expect(conversation.messages.where(content_type: :input_csat)).to be_empty
  end

  it 'sends it to everyone else' do
    described_class.new(conversation: conversation).perform

    expect(provider).to have_received(:send_template)
  end
end
