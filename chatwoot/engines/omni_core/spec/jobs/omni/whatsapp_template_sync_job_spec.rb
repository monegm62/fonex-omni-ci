# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A39: Meta sends one event per template; an account's templates are downloaded once for all its numbers.
RSpec.describe Omni::WhatsappTemplateSyncJob do
  let(:account) { Account.create!(name: 'Template sync WS') }
  let(:json) { { 'Content-Type' => 'application/json' } }
  let(:list) { [{ 'name' => 'new_offer', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED' }] }
  let!(:configs) { (1..3).map { |i| number("+20120000720#{i}", "pn-sync-#{i}") } }
  let(:download) { %r{/waba-sync/message_templates\?limit=250\z} }

  before do
    stub_request(:get, %r{/waba-sync\?fields=}).to_return(
      status: 200, headers: json, body: { marketing_messages_onboarding_status: 'ONBOARDED' }.to_json
    )
  end

  def number(phone, phone_number_id, workspace: account, waba: 'waba-sync')
    allow_any_instance_of(Channel::Whatsapp).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => "tok-#{phone_number_id}", 'phone_number_id' => phone_number_id,
                         'business_account_id' => waba, 'app_secret' => 's' }
    )
    allow_any_instance_of(Channel::Whatsapp).to receive(:sync_templates).and_call_original
    inbox = Inbox.create!(account: workspace, name: phone, channel: channel)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: phone_number_id, brand_label: 'WA')
  end

  def templates_of(config) = Channel::Whatsapp.find(config.inbox.channel_id).message_templates

  def event(name)
    Omni::WhatsappAccountEventHandler.handle_change!(
      waba_id: 'waba-sync', change: { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_name: name } }
    )
  end

  it 'turns 50 template events of an account with three numbers into one download for all of them' do
    request = stub_request(:get, download).to_return(status: 200, headers: json, body: { data: list }.to_json)
    50.times { |i| event("template_#{i}") }
    expect(described_class).to have_been_enqueued.once
    described_class.perform_now(configs.first.id)

    expect(request).to have_been_requested.once
    expect(configs.map { |config| templates_of(config) }).to all(eq(list))
    expect(configs.map { |config| config.reload.connection_status }).to all(eq('connected'))
    expect(Omni::WhatsappMarketingRoute.new(Channel::Whatsapp.find(configs.last.inbox.channel_id)).address).to eq('marketing_messages')
  end

  # A20: a rule whose template cannot be used any more sends nothing, so somebody must hear of it.
  describe 'the template of a store rule' do
    let(:shipped) { { 'name' => 'shipped', 'language' => 'en_US', 'category' => 'UTILITY', 'status' => 'APPROVED', 'components' => [] } }
    let(:alerts) { Omni::AuditLog.where(account_id: account.id).alerts }

    before do
      configs.each { |config| config.inbox.channel.update_columns(message_templates: [shipped]) }
      Omni::StoreEventRule.create!(account: account, event_type: 'order_shipped', enabled: true, channel_config: configs.last.reload,
                                   template_name: 'shipped', template_language: 'en_US', variables: [])
    end

    def sync(templates)
      stub_request(:get, download).to_return(status: 200, headers: json, body: { data: templates }.to_json)
      described_class.perform_now(configs.first.id)
    end

    it 'rings once when Meta moves it to another category, whichever number was asked' do
      sync([shipped, *list])
      expect(alerts).to be_empty

      2.times { sync([shipped.merge('category' => 'MARKETING')]) }
      expect(alerts.pluck(:action)).to eq(['store_events.template_unusable'])
      expect(alerts.first.metadata).to eq('event_type' => 'order_shipped', 'template_name' => 'shipped')
    end

    it 'says nothing about a rule that is Off' do
      Omni::StoreEventRule.update_all(enabled: false)
      sync([shipped.merge('status' => 'PAUSED')])
      expect(alerts).to be_empty
    end

    it 'passes on the notice Meta sends a day before, once, and only for a template a rule uses' do
      notice = lambda do |name|
        value = { message_template_id: 1, message_template_name: name, message_template_language: 'en-US', new_category: 'UTILITY',
                  correct_category: 'MARKETING', category_update_timestamp: Time.utc(2027, 1, 5, 9).to_i }
        Omni::WhatsappAccountEventHandler.handle_change!(waba_id: 'waba-sync', change: { field: 'template_category_update', value: value })
      end
      2.times { notice.call('shipped') }
      notice.call('unused')

      expect(alerts.pluck(:action)).to eq(['store_events.template_category_notice'])
      expect(alerts.first.metadata).to eq('template_name' => 'shipped', 'new_category' => 'MARKETING', 'on' => '2027-01-05')
    end
  end

  it 'waits half a minute, and lets an event during the download ask for another one' do
    freeze_time do
      expect { event('a') }.to have_enqueued_job(described_class).at(30.seconds.from_now)
    end
    stub_request(:get, download).to_return do
      event('b')
      { status: 200, headers: json, body: { data: list }.to_json }
    end

    expect { described_class.perform_now(configs.first.id) }.to have_enqueued_job(described_class).once
  end

  it 'keeps the lists it has when Meta refuses, asking with the next number\'s token' do
    stub_request(:get, download).with(headers: { 'Authorization' => 'Bearer tok-pn-sync-1' }).to_return(status: 401, body: '')
    working = stub_request(:get, download).with(headers: { 'Authorization' => 'Bearer tok-pn-sync-2' })
                                          .to_return(status: 200, headers: json, body: { data: list }.to_json)
    described_class.perform_now(configs.first.id)

    expect(working).to have_been_requested.once
    expect(configs.map { |config| templates_of(config) }).to all(eq(list))
  end

  it 'tries the next number when a download breaks off' do
    stub_request(:get, download).with(headers: { 'Authorization' => 'Bearer tok-pn-sync-1' }).to_timeout
    stub_request(:get, download).with(headers: { 'Authorization' => 'Bearer tok-pn-sync-2' })
                                .to_return(status: 200, headers: json, body: { data: list }.to_json)
    described_class.perform_now(configs.first.id)

    expect(configs.map { |config| templates_of(config) }).to all(eq(list))
    expect(configs.map { |config| config.reload.connection_status }).to all(eq('connected'))
  end

  it 'asks about marketing whatever the downloads did, so a broken one does not start again with every message' do
    stub_request(:get, download).to_raise(Errno::ECONNRESET)
    question = stub_request(:get, %r{/waba-sync\?fields=}).to_timeout
    described_class.perform_now(configs.first.id)
    channel = Channel::Whatsapp.find(configs.first.inbox.channel_id)

    expect(configs.first.reload.connection_status).to eq('warning')
    expect(question).to have_been_requested.once
    message = { template: { name: 'new_offer', language: { code: 'en_US' } } }
    answer = instance_double(HTTParty::Response, code: 200)
    send_one = -> { Omni::WhatsappMarketingRoute.deliver(channel: channel, body: message, marketing: true) { answer } }
    expect(&send_one).not_to have_enqueued_job(described_class)
    travel_to(61.minutes.from_now) { expect(&send_one).to have_enqueued_job(described_class).once }
  end

  it 'does not save a list whose second page failed' do
    known = [{ 'name' => 'kept', 'language' => 'en_US' }]
    Channel::Whatsapp.where(id: configs.map { |config| config.inbox.channel_id }).update_all(message_templates: known)
    first_page = { data: list, paging: { cursors: { after: 'c1' } } }
    stub_request(:get, download).to_return(status: 200, headers: json, body: first_page.to_json)
    stub_request(:get, %r{/waba-sync/message_templates\?.*after=c1})
      .to_return(status: 500, headers: json, body: '{}')
    described_class.perform_now(configs.first.id)

    expect(configs.map { |config| templates_of(config) }).to all(eq(known))
  end

  it 'gives nothing to another workspace with the same account id, nor to another account' do
    foreign = number('+201200007211', 'pn-sync-x', workspace: Account.create!(name: 'Foreign WS'))
    other = number('+201200007212', 'pn-sync-y', waba: 'waba-else')
    stub_request(:get, download).to_return(status: 200, headers: json, body: { data: list }.to_json)
    described_class.perform_now(configs.first.id)

    expect([foreign, other].map { |config| templates_of(config) }).to all(be_blank)
  end

  it 'asks again after the terms of the Marketing Messages API were accepted, whoever\'s id the event carries' do
    expect do
      Omni::WhatsappAccountEventHandler.handle_change!(
        waba_id: 'portfolio-1',
        change: { field: 'account_update', value: { event: 'MM_LITE_TERMS_SIGNED', waba_info: { waba_id: 'waba-sync' } } }
      )
    end.to have_enqueued_job(described_class).once
  end
end
