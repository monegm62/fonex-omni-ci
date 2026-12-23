# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Meta policy: Chatwoot's old campaigns have no consent, opt-out or limit, so none is sent.
RSpec.describe 'Legacy Chatwoot campaigns are switched off', type: :request do
  let(:account) { create(:account) }
  let(:admin) { create(:user, account: account, role: :administrator) }
  let(:channel) do
    create(:channel_whatsapp, account: account, provider: 'whatsapp_cloud', validate_provider_config: false, sync_templates: false)
  end
  let(:web_inbox) { create(:inbox, account: account, channel: create(:channel_widget, account: account)) }
  let!(:campaign) { create(:campaign, account: account, inbox: channel.inbox) }

  it 'does not schedule, trigger or send a one-off campaign' do
    expect { TriggerScheduledItemsJob.perform_now }.not_to have_enqueued_job(Campaigns::TriggerOneoffCampaignJob)
    expect { campaign.trigger! }.not_to have_enqueued_job(Campaigns::SendWhatsappBatchJob)
    expect(campaign.reload).to be_active
  end

  it 'ignores a batch queued earlier and never calls a sender' do
    expect_any_instance_of(Channel::Whatsapp).not_to receive(:send_template)

    Campaigns::SendWhatsappBatchJob.perform_now(campaign)
    Whatsapp::OneoffCampaignService.new(campaign: campaign).perform_batch(0)
    Whatsapp::OneoffCampaignService.new(campaign: campaign).perform

    expect(campaign.reload).to be_active
  end

  it 'refuses to create or edit a campaign that would send' do
    post "/api/v1/accounts/#{account.id}/campaigns",
         params: { campaign: { title: 'Promo', message: 'Hi', inbox_id: channel.inbox.id } },
         headers: admin.create_new_auth_token, as: :json
    expect(response).to have_http_status(:forbidden)

    patch "/api/v1/accounts/#{account.id}/campaigns/#{campaign.display_id}",
          params: { campaign: { title: 'Promo 2' } }, headers: admin.create_new_auth_token, as: :json
    expect(response).to have_http_status(:forbidden)
  end

  it 'still allows a website campaign, but not moving it to a messaging inbox' do
    post "/api/v1/accounts/#{account.id}/campaigns",
         params: { campaign: { title: 'Hello', message: 'Hi', inbox_id: web_inbox.id,
                               trigger_rules: { url: 'https://demo.local' } } },
         headers: admin.create_new_auth_token, as: :json
    expect(response).to have_http_status(:success)

    patch "/api/v1/accounts/#{account.id}/campaigns/#{response.parsed_body['id']}",
          params: { campaign: { inbox_id: channel.inbox.id } }, headers: admin.create_new_auth_token, as: :json
    expect(response).to have_http_status(:forbidden)
  end
end
