# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A19: marketing templates leave through Meta's Marketing Messages API when the account is on it.
RSpec.describe Omni::WhatsappMarketingRoute do
  let(:account) { Account.create!(name: 'Marketing route WS') }
  let(:json) { { 'Content-Type' => 'application/json' } }
  let(:channel) { number('+201200007101', 'pn-route-1') }
  let(:config) { channel.inbox && Omni::ChannelConfig.find_by!(inbox_id: channel.inbox.id) }
  let(:body) do
    { messaging_product: 'whatsapp', to: '201200007199', type: 'template', biz_opaque_callback_data: 'omni-cr:1',
      template: { name: 'promo', language: { code: 'en_US' } } }
  end
  let(:cloud) { %r{/pn-route-1/messages\z} }
  let(:marketing) { %r{/pn-route-1/marketing_messages\z} }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  def number(phone, phone_number_id, workspace: account, waba: 'waba-route')
    created = Channel::Whatsapp.create!(
      account: workspace, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => phone_number_id, 'business_account_id' => waba, 'app_secret' => 's' }
    )
    created.update_columns(message_templates: [
                             { 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED' },
                             { 'name' => 'receipt', 'language' => 'en_US', 'category' => 'UTILITY', 'status' => 'APPROVED' }
                           ])
    inbox = Inbox.create!(account: workspace, name: phone, channel: created)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: phone_number_id, brand_label: 'WA')
    created.reload
  end

  # What Meta last said about the account.
  def known(status, target: channel, **more)
    target.provider_config = target.provider_config.merge(
      'marketing_api' => { 'waba' => 'waba-route', 'status' => status, 'checked_at' => Time.current.iso8601, **more.stringify_keys }
    )
    target.update_columns(provider_config: target.provider_config)
    target.reload
  end

  def accepts(url, id = 'wamid.1')
    stub_request(:post, url).to_return(status: 200, headers: json, body: { messages: [{ id: id }] }.to_json)
  end

  def refuses(url, code, status: 400, message: 'refused')
    stub_request(:post, url).to_return(status: status, headers: json, body: { error: { code: code, message: message } }.to_json)
  end

  def deliver(marketing: true, payload: body)
    described_class.deliver(channel: channel, body: payload, marketing: marketing) do |address, sent|
      HTTParty.post("https://graph.facebook.com/v25.0/pn-route-1/#{address}", body: sent.to_json, headers: json)
    end
  end

  def code_of(response) = response.parsed_response.dig('error', 'code')

  describe 'the address' do
    it 'is the Marketing Messages API for a marketing template of an account that is on it' do
      known('ONBOARDED')
      sent = accepts(marketing)

      expect(deliver.parsed_response.dig('messages', 0, 'id')).to eq('wamid.1')
      expect(sent).to have_been_requested.once
    end

    it 'is the Cloud API for every other template, and for an account that did not accept the terms' do
      known('ONBOARDED')
      sent = accepts(cloud)
      deliver(marketing: false)
      known('ELIGIBLE')
      deliver

      expect(sent).to have_been_requested.twice
    end

    it 'follows the choice of the admin, and then never tries the other one' do
      known('ONBOARDED')
      channel.tap { |c| described_class.new(c).configure!(route: 'cloud_api') }
      refused = refuses(cloud, 131_063)
      other = accepts(marketing)

      expect(code_of(deliver)).to eq(131_063)
      expect(refused).to have_been_requested.once
      expect(other).not_to have_been_requested
    end

    describe 'from the day the Cloud API closes' do
      around { |example| travel_to(Time.utc(2027, 10, 13, 0, 1)) { example.run } }

      it 'is the Marketing Messages API, also for a number fixed to the Cloud API' do
        sent = accepts(marketing)
        deliver
        described_class.new(channel).configure!(route: 'cloud_api')
        deliver

        expect(sent).to have_been_requested.twice
        expect(described_class.new(channel).summary).to include(route: 'cloud_api', address: 'marketing_messages')
      end

      it 'is still the Cloud API for an account known as not ready, until Meta refuses it there' do
        known('ELIGIBLE')
        old_way = accepts(cloud)
        expect(deliver.success?).to be(true)
        expect(old_way).to have_been_requested.once

        refused = refuses(cloud, 131_063)
        refuses(marketing, 134_102, status: 500)
        2.times { expect(code_of(deliver)).to eq(134_102) }
        expect(refused).to have_been_requested.twice # the accepted one and one refusal
      end
    end

    it 'does not use the answer about an earlier business account' do
      known('ONBOARDED')
      channel.update_columns(provider_config: channel.provider_config.merge('business_account_id' => 'waba-new'))

      expect(described_class.new(channel.reload).address).to eq('messages')
    end
  end

  describe 'the second address' do
    it 'takes a message the Cloud API refused because marketing is switched off there, and remembers it' do
      known('ELIGIBLE')
      refused = refuses(cloud, 131_063)
      sent = accepts(marketing)
      2.times { deliver }

      expect(refused).to have_been_requested.once
      expect(sent).to have_been_requested.twice
    end

    [131_055, 134_100, 134_101].each do |code|
      it "takes a message the Marketing Messages API refused with #{code}, without asking again for the next one" do
        known('ONBOARDED')
        refused = refuses(marketing, code)
        sent = accepts(cloud)
        2.times { expect(deliver.success?).to be(true) }

        expect(refused).to have_been_requested.once
        expect(sent).to have_been_requested.twice
      end
    end

    it 'takes a message refused with 134102, which Meta answers with 500' do
      known('ONBOARDED')
      refuses(marketing, 134_102, status: 500)
      sent = accepts(cloud)

      expect(deliver.success?).to be(true)
      expect(sent).to have_been_requested.once
    end

    it 'is never tried after an answer that did not come, a server error or any other refusal' do
      known('ONBOARDED')
      other = accepts(cloud)
      [{ status: 500, body: 'oops' }, { status: 502, body: { error: { code: 2 } }.to_json },
       { status: 500, body: { error: { code: 134_100 } }.to_json }, { status: 400, body: { error: { code: 131_049 } }.to_json },
       { status: 400, body: { error: { code: 100, message: 'x' } }.to_json }]
        .each do |answer|
          stub_request(:post, marketing).to_return(headers: json, **answer)
          deliver
        end
      stub_request(:post, marketing).to_timeout
      expect { deliver }.to raise_error(Net::OpenTimeout)

      expect(other).not_to have_been_requested
    end

    it 'answers with the first refusal when both refuse, so the reason shown is the real one' do
      known('ONBOARDED')
      refuses(marketing, 134_101)
      refuses(cloud, 131_063)

      expect(code_of(deliver)).to eq(134_101)
      expect(described_class.new(channel.reload).address).to eq('marketing_messages')
    end

    it 'is not used for a utility template that Meta now calls marketing: consent was not asked for that' do
      known('ONBOARDED')
      refuses(cloud, 131_063)
      other = accepts(marketing)

      expect { deliver(marketing: false) }.to have_enqueued_job(Omni::WhatsappTemplateSyncJob).with(config.id)
      expect(other).not_to have_been_requested
    end
  end

  it 'sends without our reference when Meta does not know that field here, and does not ask again' do
    known('ONBOARDED')
    with = stub_request(:post, marketing).with(body: /biz_opaque_callback_data/).to_return(
      status: 400, headers: json,
      body: { error: { code: 100, error_data: { details: 'Unexpected key "biz_opaque_callback_data"' } } }.to_json
    )
    without = stub_request(:post, marketing).with { |request| request.body.exclude?('biz_opaque') }
                                            .to_return(status: 200, headers: json, body: { messages: [{ id: 'wamid.2' }] }.to_json)
    2.times { expect(deliver.success?).to be(true) }

    expect(with).to have_been_requested.once
    expect(without).to have_been_requested.twice
  end

  describe 'the Messaging account (A38)' do
    it 'is named on every message when the channel has one' do
      described_class.new(channel).configure!(messaging_account_id: '15550100123')
      known('ELIGIBLE')
      sent = stub_request(:post, cloud).with(body: hash_including('messaging_account_id' => '15550100123'))
                                       .to_return(status: 200, headers: json, body: { messages: [{ id: 'w' }] }.to_json)
      deliver
      deliver(marketing: false)

      expect(sent).to have_been_requested.twice
    end

    it 'is not named otherwise' do
      sent = accepts(cloud)
      deliver(marketing: false)

      expect(sent.with { |request| request.body.exclude?('messaging_account_id') }).to have_been_requested.once
    end

    it 'takes the Cloud API when the other address does not know the field: another account must not be charged' do
      described_class.new(channel).configure!(messaging_account_id: '15550100123')
      known('ONBOARDED')
      refuses(marketing, 100, message: 'Unexpected key "messaging_account_id"')
      sent = accepts(cloud)

      expect(deliver.success?).to be(true)
      expect(sent.with(body: /15550100123/)).to have_been_requested.once
    end
  end

  describe 'the check with Meta' do
    let(:question) { %r{/waba-route\?fields=marketing_messages_onboarding_status,disable_marketing_messages_on_cloud_api\z} }

    def answers(**fields)
      stub_request(:get, question).to_return(status: 200, headers: json, body: { id: 'waba-route', **fields }.to_json)
    end

    it 'is asked for by a marketing message at most once a day, and never by another message' do
      accepts(cloud)
      expect { deliver(marketing: false) }.not_to have_enqueued_job(Omni::WhatsappTemplateSyncJob)
      expect { 3.times { deliver } }.to have_enqueued_job(Omni::WhatsappTemplateSyncJob).with(config.id).once
      known('ELIGIBLE')
      expect { deliver }.not_to have_enqueued_job(Omni::WhatsappTemplateSyncJob)
    end

    it 'is kept for all numbers of the account in this workspace only' do
      other_number = number('+201200007102', 'pn-route-2')
      other_company = number('+201200007103', 'pn-route-3', workspace: Account.create!(name: 'Other WS'))
      answers(marketing_messages_onboarding_status: 'ONBOARDED')
      described_class.new(channel).refresh!

      expect(described_class.new(other_number.reload).address).to eq('marketing_messages')
      expect(described_class.new(other_company.reload).summary).to include(address: 'messages', missing: 'not_checked')
    end

    { 'ONBOARDED' => nil, 'ELIGIBLE' => 'terms', 'INELIGIBLE' => 'not_eligible' }.each do |status, missing|
      it "shows what is missing for #{status}" do
        answers(marketing_messages_onboarding_status: status)
        described_class.new(channel).refresh!

        expect(described_class.new(channel.reload).summary).to include(route: 'automatic', missing: missing, checked_at: be_present)
      end
    end

    it 'keeps what another job learned at the same moment' do
      known('ELIGIBLE')
      late = described_class.new(Channel::Whatsapp.find(channel.id))
      late.summary
      refuses(cloud, 131_063)
      accepts(marketing)
      deliver
      stub_request(:get, question).to_timeout
      late.refresh!

      expect(described_class.new(channel.reload).address).to eq('marketing_messages')
    end

    it 'keeps the last answer when Meta does not answer, and says so when there never was one' do
      stub_request(:get, question).to_timeout
      described_class.new(channel).refresh!
      expect(described_class.new(channel.reload).summary).to include(missing: 'check_failed')

      known('ONBOARDED')
      described_class.new(channel).refresh!
      expect(described_class.new(channel.reload).address).to eq('marketing_messages')
    end
  end

  describe 'every sender' do
    let(:inbox) { channel.inbox }
    let(:contact) { Contact.create!(account: account, name: 'Mona', phone_number: '+201200007199') }
    let(:conversation) do
      link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: '201200007199')
      Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: link)
    end
    let(:campaign) do
      Omni::Campaign.create!(
        account: account, channel_config: config, inbox: inbox, name: 'Route', template_name: 'promo', template_language: 'en_US',
        template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running'
      )
    end
    let(:recipient) do
      Omni::CampaignRecipient.create!(campaign: campaign, account: account, phone_e164: '+201200007199',
                                      phone_hmac: Omni::PhoneHmac.for_phone('+201200007199'), status: 'pending', variables: [])
    end

    before do
      channel.update_columns(phone_number_health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN' },
                             phone_number_health_checked_at: Time.current)
      Redis::Alfred.delete("omni:tb:ws:#{account.id}")
      Redis::Alfred.delete('omni:tb:num:pn-route-1')
      known('ONBOARDED')
      recipient
    end

    def template_message(name)
      conversation.messages.create!(
        account: account, inbox: inbox, message_type: :outgoing, content: 'Hi',
        additional_attributes: { 'template_params' => { 'name' => name, 'language' => 'en_US', 'processed_params' => {} } }
      )
    end

    it 'sends a campaign there, and Meta\'s price report still finds its row' do
      sent = accepts(marketing, 'wamid.camp')
      Omni::CampaignDispatcher.new(campaign.id).call
      Omni::CampaignStatusHandler.handle!(inbox: inbox, status: {
                                            id: 'wamid.camp', status: 'delivered', timestamp: '1',
                                            pricing: { billable: true, pricing_model: 'PMP', category: 'marketing_lite' }
                                          })

      expect(sent).to have_been_requested.once
      expect(recipient.reload).to have_attributes(status: 'delivered', wamid: 'wamid.camp', pricing_category: 'marketing_lite')
    end

    it 'never repeats a campaign message whose answer was lost' do
      stub_request(:post, marketing).to_raise(Net::ReadTimeout)
      other = accepts(cloud)
      2.times { Omni::CampaignDispatcher.new(campaign.id).call }

      expect(a_request(:post, marketing)).to have_been_made.once
      expect(other).not_to have_been_requested
      expect(recipient.reload.status).to eq('unknown')
    end

    it 'waits ten minutes for a new template when there is no other way' do
      known('ONBOARDED', cloud_off: true)
      refuses(marketing, 134_101)

      expect(Omni::CampaignDispatcher.new(campaign.id).call).to eq(600.0)
      expect(recipient.reload).to have_attributes(status: 'pending', next_attempt_at: be_within(5.seconds).of(10.minutes.from_now))
      expect(campaign.reload.status).to eq('running')
    end

    it 'pauses the campaign of an account that is not ready, and keeps the message for later' do
      known('ELIGIBLE', cloud_off: true)
      refuses(marketing, 134_102, status: 500)
      Omni::CampaignDispatcher.new(campaign.id).call

      expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'marketing_api')
      expect(recipient.reload.status).to eq('pending')
    end

    it 'sends an agent\'s marketing template there, and a utility template not' do
      allow(Omni::MarketingOptOutGuard).to receive(:ensure_sendable!)
      new_way = accepts(marketing, 'wamid.m')
      old_way = accepts(cloud, 'wamid.u')
      first = template_message('promo')
      second = template_message('receipt')
      [first, second].each { |message| SendReplyJob.perform_now(message.id) }

      expect(new_way.with(body: /omni-msg:#{first.id}/)).to have_been_requested.once
      expect(old_way.with(body: /omni-msg:#{second.id}/)).to have_been_requested.once
      expect([first, second].map { |message| message.reload.source_id }).to eq(%w[wamid.m wamid.u])
    end

    it 'still refuses a marketing template to a customer who asked to stop' do
      Omni::CampaignOptOut.create!(account: account, phone_hmac: Omni::PhoneHmac.for_phone('+201200007199'), source: 'keyword')
      sent = accepts(marketing)
      message = template_message('promo')
      SendReplyJob.perform_now(message.id)

      expect(sent).not_to have_been_requested
      expect(message.reload).to have_attributes(status: 'failed', external_error: 'customer_opted_out')
    end
  end
end
