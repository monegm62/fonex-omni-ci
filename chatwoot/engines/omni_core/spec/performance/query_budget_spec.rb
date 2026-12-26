# frozen_string_literal: true

require_relative '../omni_spec_helper'

# How many SQL statements the work that runs all day needs, as counted on 2026-12-26. Numbers, not times, so a
# busy machine changes nothing. A change that needs more must say why here. A customer's message: see
# inbound_message_cost_spec.rb.
RSpec.describe 'SQL statements of the work that runs all day' do
  include ActiveSupport::Testing::TimeHelpers

  let(:account) { Account.create!(name: 'Budget') }
  let(:config) do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: '+15550108101', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'k', 'phone_number_id' => 'pn-budget', 'business_account_id' => 'waba-budget', 'app_secret' => 's' }
    )
    channel.update_columns(phone_number_health: { 'messaging_limit_tier' => 'TIER_1K', 'business_portfolio_id' => 'pf-budget' },
                           phone_number_health_checked_at: Time.current)
    inbox = Inbox.create!(account: account, name: 'WA', channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'budget', brand_label: 'budget')
  end

  before { Redis::Alfred.with { |conn| conn.keys('omni:*').each { |key| conn.del(key) } } }

  def statements(&)
    count = 0
    counter = lambda do |*, event|
      count += 1 unless event[:cached] || event[:name] == 'SCHEMA' || event[:sql].match?(/\A(RELEASE |ROLLBACK TO )?SAVEPOINT/)
    end
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record', &)
    count
  end

  def campaign
    @campaign ||= Omni::Campaign.create!(
      account: account, channel_config: config, inbox: config.inbox, name: 'Budget', template_name: 'promo', template_language: 'en',
      template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running', started_at: 1.hour.ago
    )
  end

  def person(status = 'sent')
    Omni::CampaignRecipient.create!(campaign: campaign, account: account, phone_hmac: SecureRandom.hex(8), status: status,
                                    sent_at: 1.minute.ago)
  end

  # Quiet for hours, and queued for people: the usual state of a busy inbox at night.
  def waiting_chat(inbox, workgroup)
    contact = Contact.create!(account: account, name: 'Waiting')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: format('1555010%04d', contact.id % 10_000))
    conversation = Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: link)
    conversation.update_columns(last_activity_at: 5.hours.ago)
    Omni::QueueEntry.create!(account: account, conversation: conversation, workgroup: workgroup, status: 'queued', enqueued_at: 5.hours.ago)
  end

  it 'reads a campaign report with one look and one write' do
    row = person
    status = { id: 'wamid.budget', status: 'delivered', timestamp: Time.current.to_i.to_s, biz_opaque_callback_data: "omni-cr:#{row.id}" }
    value = { metadata: { display_phone_number: '15550108101', phone_number_id: 'pn-budget' }, statuses: [status] }
    payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: value }] }] }.with_indifferent_access

    # The channel, its inbox, the person with the campaign, the write.
    expect(statements { Webhooks::WhatsappEventsJob.perform_now(payload) }).to be <= 4
    expect(row.reload.status).to eq('delivered')
  end

  it 'asks what a daily limit needs once a minute, whatever was sent' do
    look = -> { Omni::CampaignPortfolioBudget.new(account_id: account.id, channel_config: config).seed! }
    person
    look.call

    expect(statements { look.call }).to eq(0)
    travel(61.seconds) { expect(statements { look.call }).to be <= 4 }
  end

  it 'looks for work with a fixed number of questions in every sweep' do
    config.update_columns(inactivity_settings: { 'enabled' => true, 'enabled_at' => 1.day.ago.iso8601, 'close_after_minutes' => 30 })
    workgroup = Omni::Workgroup.create!(account: account, name: 'People', priority: 1)
    2.times { person('delivered') }
    sweeps = {
      Omni::AgentDisconnectSweepJob => 1, Omni::HandoverTimeoutSweepJob => 1, Omni::InactivitySweepJob => 3,
      Omni::SlaSweepJob => 4, Omni::CampaignWatchdogJob => 9, Omni::ChannelHealthSweepJob => 6, Omni::ReportMetricsRefreshJob => 1
    }
    sweeps.each_key(&:perform_now) # what a first run settles does not count
    few = sweeps.keys.index_with { |sweep| statements { sweep.perform_now } }
    5.times { waiting_chat(config.inbox, workgroup) }
    5.times { |i| Account.create!(name: "Idle #{i}") }
    Omni::ReportMetricsRefreshJob.perform_now
    many = sweeps.keys.index_with { |sweep| statements { sweep.perform_now } }

    expect(many).to eq(few)
    sweeps.each { |sweep, limit| expect(many[sweep]).to be <= limit, "#{sweep.name}: #{many[sweep]} statements, #{limit} allowed" }
  end

  it 'makes no picture of the monitor that nobody looks at' do
    id = account.id
    ActiveJob::Base.queue_adapter.enqueued_jobs.clear

    expect(statements { 10.times { Omni::MonitorSnapshotPublisher.notify!(account_id: id) } }).to eq(0)
    expect(ActiveJob::Base.queue_adapter.enqueued_jobs.pluck('job_class')).not_to include('Omni::MonitorBroadcastJob')
  end
end
