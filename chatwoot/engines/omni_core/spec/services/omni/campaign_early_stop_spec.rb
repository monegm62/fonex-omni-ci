# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A34: a list most of which is bad stops before the rest of it goes out.
RSpec.describe Omni::CampaignEarlyStop do
  let(:account) { Account.create!(name: 'Early stop WS') }
  let(:admin) { User.create!(name: 'Admin', email: 'early.stop@demo.local', password: 'Password123!') }
  let(:config) do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: '+201200007301', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => 'pn-early', 'business_account_id' => 'waba-early', 'app_secret' => 's' }
    )
    template = { 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED' }
    channel.update_columns(message_templates: [template])
    inbox = Inbox.create!(account: account, name: 'WA', channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'early', brand_label: 'early')
  end
  let(:campaign) { new_campaign }

  def new_campaign(**more)
    Omni::Campaign.create!(
      account: account, channel_config: config, inbox: config.inbox, creator: admin, name: 'Early', template_name: 'promo',
      template_language: 'en_US', template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running',
      started_at: 1.hour.ago, **more
    )
  end

  def results(count, status: 'delivered', code: nil, at: 30.minutes.ago, target: campaign)
    @last = @last.to_i
    Omni::CampaignRecipient.insert_all!(Array.new(count) do
      @last += 1
      { campaign_id: target.id, account_id: account.id, phone_e164: format('+20120000%04d', @last), phone_hmac: "early-#{@last}",
        status: status, error_code: code, sent_at: at, created_at: at, updated_at: at }
    end)
  end

  def opt_out(numbers)
    numbers.each { |n| Omni::CampaignOptOut.create!(account: account, phone_hmac: "early-#{n}", source: 'keyword') }
  end

  it 'pauses when more than 15 percent cannot be reached, and says so to the admins' do
    results(169)
    results(31, status: 'failed', code: '131026')
    described_class.check_all!

    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'many_refusals')
    expect(Omni::AuditLog.find_by!(account_id: account.id, action: 'campaign.auto_paused').metadata)
      .to include('pause_reason' => 'many_refusals', 'results' => 200, 'unreached' => 31)
  end

  it 'lets 15 percent pass, and waits for 200 results' do
    results(170)
    results(30, status: 'failed', code: '131026')
    small = new_campaign
    results(100, status: 'failed', code: '131026', target: small)
    described_class.check_all!

    expect([campaign, small].map { |c| c.reload.status }).to all(eq('running'))
  end

  it 'pauses when more than 3 percent stop: in WhatsApp, or by writing' do
    results(196)
    results(4, status: 'failed', code: '131050')
    # People the company itself blocked say nothing about the list.
    results(20, status: 'failed', code: '130403')
    opt_out(1..2)
    described_class.check_all!
    expect(campaign.reload.status).to eq('running')

    opt_out([3])
    described_class.check_all!
    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'many_refusals')
  end

  it 'counts only stops the person asked for, not those an admin, the API or a contact merge wrote' do
    results(200)
    (1..20).each { |n| Omni::CampaignOptOut.create!(account: account, phone_hmac: "early-#{n}", source: n.odd? ? 'manual' : 'api') }
    described_class.check_all!
    expect(campaign.reload.status).to eq('running')

    (21..27).zip(%w[keyword button user_preferences meta_131050].cycle) do |n, source|
      Omni::CampaignOptOut.create!(account: account, phone_hmac: "early-#{n}", source: source)
    end
    described_class.check_all!
    expect(campaign.reload.status).to eq('paused')
  end

  it 'goes on with the other campaigns when one cannot be checked' do
    broken = campaign
    fine = new_campaign
    results(200, status: 'failed', code: '131026', target: fine)
    allow(described_class).to receive(:check!).and_call_original
    allow(described_class).to receive(:check!).with(broken).and_raise(ActiveRecord::QueryCanceled)
    expect(Rails.logger).to receive(:error).with(/campaign_id=#{broken.id}/).at_least(:once)
    described_class.check_all!

    expect(fine.reload.status).to eq('paused')
  end

  it 'counts neither what we held back ourselves, nor old stops, nor messages without a result' do
    results(150)
    results(60, status: 'failed', code: 'customer_opted_out')
    results(60, status: 'sent')
    Omni::CampaignOptOut.create!(account: account, phone_hmac: 'early-1', source: 'keyword', created_at: 2.days.ago)
    described_class.check_all!

    expect(campaign.reload.status).to eq('running')
  end

  it 'starts counting again after an admin resumes' do
    results(160)
    results(40, status: 'failed', code: '131026')
    Omni::CampaignRecipient.create!(campaign: campaign, account: account, phone_e164: '+201200009999',
                                    phone_hmac: 'last', status: 'pending')
    described_class.check_all!
    Omni::CampaignLifecycleService.new(campaign: campaign.reload, user: admin).resume!
    described_class.check_all!
    expect(campaign.reload.status).to eq('running')

    results(150, at: 1.minute.from_now)
    results(50, status: 'failed', code: '131026', at: 1.minute.from_now)
    described_class.check_all!
    expect(campaign.reload.status).to eq('paused')
  end

  it 'does not search the whole list for a few stops' do
    results(400)
    opt_out(1..2)
    statements = []
    note = ->(*, event) { statements << event[:sql] }
    ActiveSupport::Notifications.subscribed(note, 'sql.active_record') { described_class.check!(campaign) }

    expect(statements.grep(/bsuid_hmac IN/)).to be_empty
    expect(campaign.reload.status).to eq('running')
  end

  it 'leaves store messages alone' do
    store = new_campaign(origin: 'store_event')
    results(200, status: 'failed', code: '131026', target: store)
    described_class.check_all!

    expect(store.reload.status).to eq('running')
  end
end
