# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe 'Omni campaign send safety' do
  let!(:account) { Account.create!(name: 'Safety WS') }
  let!(:admin) { User.create!(email: 'safe.adm@demo.local', name: 'Safe Admin', password: 'Password123!') }
  let(:template) do
    { 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
      'components' => [{ 'type' => 'BODY', 'text' => 'Hi' }] }
  end
  let(:send_url) { %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-safe-1/messages\z} }
  let!(:cfg) { create_channel(account, phone: '+201200005901', pn_id: 'pn-safe-1') }
  let!(:campaign) { create_campaign }

  before do
    Redis::Alfred.delete("omni:campaign:#{campaign.id}:dispatch")
    Redis::Alfred.delete("omni:tb:ws:#{account.id}")
    Redis::Alfred.delete('omni:tb:num:pn-safe-1')
    # A template sync also asks how the account sends marketing templates.
    stub_request(:get, %r{/waba-safe\?fields=marketing_messages_onboarding_status}).to_return(status: 200, body: '{}')
  end

  def create_channel(workspace, phone:, pn_id:)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-safe', 'app_secret' => 's' }
    )
    channel.update_columns(
      message_templates: [template],
      phone_number_health: { 'messaging_limit_tier' => 'TIER_250', 'quality_rating' => 'GREEN', 'business_portfolio_id' => 'pf-safe' },
      phone_number_health_checked_at: Time.current
    )
    inbox = Inbox.create!(account: workspace, name: "WA #{pn_id}", channel: channel)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: pn_id, brand_label: pn_id)
  end

  def create_campaign(attrs = {})
    Omni::Campaign.create!({
      account: account, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Safe',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    }.merge(attrs))
  end

  def add_recipients(count, target = campaign)
    Array.new(count) do |i|
      phone = "+2012000059#{i.to_s.rjust(2, '0')}"
      Omni::CampaignRecipient.create!(campaign: target, account: target.account, phone_e164: phone,
                                      phone_hmac: Omni::PhoneHmac.for_phone(phone), status: 'pending')
    end
  end

  def accepted(request)
    { status: 200, headers: { 'Content-Type' => 'application/json' },
      body: { messages: [{ id: "wamid.#{JSON.parse(request.body)['biz_opaque_callback_data']}" }] }.to_json }
  end

  def meta_error(code, status: 400)
    { status: status, headers: { 'Content-Type' => 'application/json' }, body: { error: { code: code } }.to_json }
  end

  def dispatch(target = campaign)
    Omni::CampaignDispatcher.new(target.id).call
  end

  def resume(target = campaign)
    Omni::CampaignLifecycleService.new(campaign: target.reload, user: admin).resume!
  end

  def healthy!
    allow_any_instance_of(Whatsapp::HealthService).to receive(:sync_health_status!)
      .and_return(quality_rating: 'GREEN', status: 'CONNECTED')
  end

  describe 'after Meta restricts' do
    def account_event(value)
      Omni::WhatsappAccountEventHandler.handle_change!(waba_id: 'waba-safe', change: { 'field' => 'account_update', 'value' => value })
    end

    def make_campaign(extra = {})
      upload = Omni::CampaignAudienceUpload.create!(
        account: account, channel_config: cfg, file_name: 'a.csv', columns: %w[phone], rows: [],
        row_count: 0, valid_count: 0, skipped: {}, expires_at: 1.hour.from_now
      )
      params = { idempotency_key: SecureRandom.uuid, name: 'R', channel_id: cfg.id, template_name: 'promo',
                 language: 'en_US', audience_upload_id: upload.id }.merge(extra)
      Omni::CampaignCreateService.new(account: account, user: admin, params: params).call
    end

    it 'keeps the restriction through a real template sync and pauses scheduled and limit-paused campaigns too' do
      scheduled = create_campaign(status: 'scheduled', scheduled_at: 1.hour.from_now)
      waiting = create_campaign(status: 'paused', pause_reason: 'daily_limit')
      add_recipients(2)
      stub_request(:post, send_url).to_return(meta_error(131_031))

      dispatch
      cfg.update!(connection_status: 'warning')
      Omni::WhatsappTemplateSyncJob.perform_now(cfg.id)

      expect(cfg.reload.connection_status).to eq('connected')
      expect([campaign, scheduled, waiting].map { |row| row.reload.pause_reason }).to all(eq('account_restricted'))
      expect { resume }.to raise_error(Omni::CampaignLifecycleService::ConflictError)
      expect(Omni::CampaignSendGate.blocker(create_campaign)&.first).to eq('account_restricted')
    end

    it 'stays closed without an end from Meta until an admin confirms and the number answers CONNECTED' do
      add_recipients(1)
      stub_request(:post, send_url).to_return(meta_error(368))
      dispatch
      cfg.reload.update_columns(restricted_at: 40.days.ago)
      healthy!
      expect { resume }.to raise_error(Omni::CampaignLifecycleService::ConflictError)

      allow_any_instance_of(Whatsapp::HealthService).to receive(:sync_health_status!).and_return(quality_rating: nil, status: nil)
      expect { make_campaign(confirm_restriction_lifted: true) }
        .to raise_error(Omni::CampaignCreateService::ValidationError, /restrict/i)

      healthy!
      Omni::CampaignLifecycleService.new(campaign: campaign.reload, user: admin).resume!(confirm_restriction_lifted: true)
      expect(campaign.reload.status).to eq('running')
      expect(cfg.reload.restriction_reason).to be_nil
    end

    it 'opens create at once when an admin confirms an open-ended restriction' do
      Omni::CampaignSendGate.restrict!(cfg, 'account_restricted')
      healthy!

      expect { make_campaign(confirm_restriction_lifted: true) }.to change(Omni::Campaign, :count).by(1)
    end

    it "keeps Meta's date when a later event gives none" do
      ends = 1.day.from_now.to_i
      account_event('event' => 'ACCOUNT_RESTRICTION', 'restriction_info' => [{ 'expiration' => ends }])
      account_event('event' => 'ACCOUNT_RESTRICTION')

      expect(cfg.reload.restricted_until.to_i).to eq(ends)
    end

    it "takes Meta's date for a restriction first recorded without one" do
      Omni::CampaignSendGate.restrict!(cfg, 'account_restricted')
      ends = 1.day.from_now.to_i
      account_event('event' => 'ACCOUNT_RESTRICTION', 'restriction_info' => [{ 'expiration' => ends }])

      expect(cfg.reload.restricted_until.to_i).to eq(ends)
    end

    it 'keeps a disabled account closed after a later dated event has run out' do
      account_event('event' => 'ACCOUNT_RESTRICTION', 'ban_info' => { 'waba_ban_state' => 'DISABLE' })
      account_event('event' => 'ACCOUNT_RESTRICTION', 'restriction_info' => [{ 'expiration' => 1.day.from_now.to_i }])
      cfg.reload.update_columns(restricted_until: 1.minute.ago)

      Omni::WhatsappTemplateSyncJob.perform_now(cfg.id)
      expect(Omni::CampaignSendGate.blocker(campaign.reload)&.first).to eq('channel_disconnected')

      healthy!
      Omni::CampaignSendGate.confirm_lifted!(cfg.reload, user: admin)
      expect(Omni::CampaignSendGate.blocker(campaign.reload)).to be_nil
    end

    it 'records an event whose expiry is already past and blocks nothing' do
      recorded = Omni::AuditLog.where(action: 'whatsapp.account_update')
      expect do
        account_event('event' => 'ACCOUNT_RESTRICTION', 'restriction_info' => [{ 'expiration' => 1.hour.ago.to_i }])
      end.to change(recorded, :count)

      expect(cfg.reload).to have_attributes(restriction_reason: nil, connection_status: 'connected')
    end

    it "keeps Meta's own expiry, also when a later error gives none" do
      ends = 7.days.from_now.to_i
      account_event('event' => 'ACCOUNT_RESTRICTION', 'restriction_info' => [{ 'expiration' => ends.to_s }])
      Omni::CampaignSendGate.restrict!(cfg.reload, 'account_restricted')

      expect(cfg.reload.restricted_until.to_i).to eq(ends)
      healthy!
      Omni::CampaignSendGate.confirm_lifted!(cfg, user: admin)
      expect(cfg.reload.restriction_reason).to eq('account_restricted')
      cfg.update_columns(restricted_until: 1.minute.ago)
      expect(Omni::CampaignSendGate.blocker(campaign.reload)).to be_nil
    end

    it 'does not let billing shorten a running spam limit' do
      Omni::CampaignSendGate.restrict!(cfg, 'spam_limit')
      ends = cfg.reload.restricted_until
      Omni::CampaignSendGate.restrict!(cfg, 'billing')

      expect(cfg.reload).to have_attributes(restriction_reason: 'spam_limit', restricted_until: ends)
    end

    it 'reopens a restricted channel on REINSTATE and queues the template sync' do
      account_event('event' => 'ACCOUNT_RESTRICTION', 'ban_info' => { 'waba_ban_state' => 'DISABLE' })
      expect(cfg.reload).to have_attributes(restriction_reason: 'account_restricted', connection_status: 'disconnected')

      expect { account_event('event' => 'DISABLED_UPDATE', 'ban_info' => { 'waba_ban_state' => 'REINSTATE' }) }
        .to have_enqueued_job(Omni::WhatsappTemplateSyncJob).with(cfg.id)

      expect(cfg.reload).to have_attributes(restriction_reason: nil, connection_status: 'connected')
    end

    it 'waits before resuming after a spam limit, and returns an unstarted campaign to its schedule' do
      scheduled = create_campaign(status: 'scheduled', scheduled_at: 3.days.from_now)
      add_recipients(1)
      stub_request(:post, send_url).to_return(meta_error(131_048))
      dispatch
      expect { resume }.to raise_error(Omni::CampaignLifecycleService::ConflictError)

      cfg.reload.update_columns(restricted_until: 1.minute.ago)
      resume(scheduled)
      expect(scheduled.reload.status).to eq('scheduled')
    end

    it 'pauses scheduled campaigns on a template event and leaves cancelled ones alone' do
      scheduled = create_campaign(status: 'scheduled', scheduled_at: 1.hour.from_now)
      cancelled = create_campaign(status: 'cancelled')
      Omni::WhatsappAccountEventHandler.handle_change!(
        waba_id: 'waba-safe', change: { 'field' => 'message_template_status_update',
                                        'value' => { 'event' => 'PAUSED', 'message_template_name' => 'promo' } }
      )

      expect(scheduled.reload.pause_reason).to eq('template_not_approved')
      expect(cancelled.reload.status).to eq('cancelled')
    end

    it 'stops for a restricted number and for a template scored RED as an object' do
      channel = cfg.inbox.channel
      channel.update_columns(phone_number_health: { 'status' => 'RESTRICTED' })
      expect(Omni::CampaignSendGate.blocker(campaign)&.first).to eq('quality')

      channel.update_columns(phone_number_health: { 'status' => 'FLAGGED' },
                             message_templates: [template.merge('quality_score' => { 'score' => 'RED' })])
      expect(Omni::CampaignSendGate.blocker(campaign)&.first).to eq('quality')
    end
  end

  describe 'RED quality' do
    it 'is found by the watchdog, pauses, and blocks resume' do
      add_recipients(1)
      cfg.inbox.channel.update_columns(phone_number_health_checked_at: 20.minutes.ago)
      allow(Omni::CampaignDispatchJob).to receive(:perform_later)
      allow_any_instance_of(Whatsapp::HealthService).to receive(:sync_health_status!) do
        cfg.inbox.channel.update_columns(phone_number_health: { 'quality_rating' => 'RED' }, phone_number_health_checked_at: Time.current)
      end

      Omni::CampaignWatchdogJob.perform_now

      expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'quality')
      expect { resume }.to raise_error(Omni::CampaignLifecycleService::ConflictError)
    end
  end

  describe 'at most once' do
    it 'sends one request per person when a second dispatcher meets rows the first still holds' do
      stub_const('Omni::CampaignDispatcher::CLAIM_SIZE', 2)
      allow(Omni::CampaignDispatchJob).to receive(:perform_later)
      add_recipients(5)
      sent = []
      stub_request(:post, send_url).to_return do |request|
        sent << JSON.parse(request.body)['biz_opaque_callback_data']
        if sent.size == 1
          Redis::Alfred.delete("omni:campaign:#{campaign.id}:dispatch")
          Redis::Alfred.delete("omni:campaign:ws:#{account.id}:dispatch")
          dispatch
        end
        accepted(request)
      end

      expect(dispatch).to eq(:stopped)
      3.times { dispatch }

      expect(sent.size).to eq(5)
      expect(sent.uniq.size).to eq(5)
    end

    it 'sends one batch for each job and queues the next' do
      stub_const('Omni::CampaignDispatcher::CLAIM_SIZE', 2)
      add_recipients(3)
      stub_request(:post, send_url).to_return { |request| accepted(request) }

      expect { expect(dispatch).to eq(:continue) }.to have_enqueued_job(Omni::CampaignDispatchJob).with(campaign.id)
      expect(WebMock).to have_requested(:post, send_url).twice
    end

    it 'waits its turn when every sending slot is taken' do
      add_recipients(1)
      slots = Array.new(Omni::CampaignDispatchSlot::SLOTS) { |index| Omni::CampaignDispatchSlot.take(9000 + index, index) }

      expect(dispatch).to eq(:busy)
      expect(WebMock).not_to have_requested(:post, send_url)
      slots.each(&:release)
    end

    it 'gives a workspace one slot, and a free one to whoever has waited longest' do
      mine = Omni::CampaignDispatchSlot.take(1, 11)
      expect(Omni::CampaignDispatchSlot.take(1, 12)).to be_nil

      others = [2, 3].map { |ws| Omni::CampaignDispatchSlot.take(ws, ws) }
      expect(Omni::CampaignDispatchSlot.take(4, 41)).to be_nil
      mine.release

      # Later comers ask first and still come after the one that has waited longest.
      expect(Omni::CampaignDispatchSlot.take(5, 51)).to be_nil
      expect(Omni::CampaignDispatchSlot.take(4, 41)).to be_nil
      expect(Omni::CampaignDispatchSlot.take(1, 11)).to be_nil
      expect(Omni::CampaignDispatchSlot.take(1, 12)).to be_present
      others.each(&:release)
    end

    it 'keeps a pace of one a second inside the job' do
      cfg.inbox.channel.update_columns(phone_number_health: cfg.inbox.channel.phone_number_health.merge('is_on_biz_app' => true))
      stub_const('Omni::CampaignDispatcher::COEXISTENCE_NUMBER_RATE', 1)
      add_recipients(2)
      stub_request(:post, send_url).to_return { |request| accepted(request) }

      dispatch

      expect(WebMock).to have_requested(:post, send_url).twice
    end

    it 'gives the worker back after the time limit and queues the rest' do
      stub_const('Omni::CampaignDispatcher::MAX_JOB_SECONDS', 0)
      rows = add_recipients(3)
      stub_request(:post, send_url).to_return { |request| accepted(request) }

      expect { expect(dispatch).to eq(:continue) }.to have_enqueued_job(Omni::CampaignDispatchJob)
      expect(rows.map { |row| row.reload.status }).to eq(%w[sent pending pending])
    end

    it 'sees a stop written by another process just before the request, with the query cache on' do
      row = add_recipients(1).first
      allow_any_instance_of(Omni::CampaignPortfolioBudget).to receive(:reserve).and_wrap_original do |original, *args|
        # Straight on the connection, so the query cache is not told.
        ActiveRecord::Base.connection.raw_connection.exec_params(
          'INSERT INTO omni.campaign_opt_outs (account_id, phone_hmac, source, created_at, updated_at) ' \
          "VALUES ($1, $2, 'keyword', now(), now())", [account.id, row.phone_hmac]
        )
        original.call(*args)
      end

      ActiveRecord::Base.cache { dispatch }

      expect(row.reload.error_code).to eq('customer_opted_out')
      expect(WebMock).not_to have_requested(:post, send_url)
    end

    it 'gives one person only the places the frequency cap leaves, across campaigns' do
      rows = [campaign, create_campaign].map { |target| add_recipients(1, target).first }
      person = { account_id: account.id, phone_hmac: rows.first.phone_hmac }
      cap = person.merge(cap: 1, window_days: 7)

      expect(Omni::CampaignFrequencyCap.reserve(recipient_id: rows.first.id, **cap)).to be(true)
      expect(Omni::CampaignFrequencyCap.reserve(recipient_id: rows.last.id, **cap)).to be(false)
      Omni::CampaignFrequencyCap.release(recipient_id: rows.first.id, **person)
      expect(Omni::CampaignFrequencyCap.reserve(recipient_id: rows.last.id, **cap)).to be(true)
    end

    it 'counts earlier sends recorded under either identity towards the cap' do
      Omni::CampaignRecipient.create!(campaign: create_campaign, account: account, bsuid_hmac: 'b-one', status: 'sent', sent_at: 1.hour.ago)

      reserved = Omni::CampaignFrequencyCap.reserve(
        account_id: account.id, phone_hmac: 'p-one', bsuid_hmac: 'b-one', recipient_id: 0, cap: 1, window_days: 7
      )
      expect(reserved).to be(false)
    end

    it 'stays cancelled when the cancel arrives during the last request' do
      add_recipients(1)
      stub_request(:post, send_url).to_return do |request|
        Omni::Campaign.find(campaign.id).update!(status: 'cancelled')
        accepted(request)
      end

      dispatch

      expect(campaign.reload.status).to eq('cancelled')
    end

    it 'never repeats a request whose answer was lost in a crash, and counts it in the budget' do
      row = add_recipients(1).first
      adapter = instance_double(Omni::WhatsappCloudSendAdapter)
      allow(adapter).to receive(:send_template).and_raise(Interrupt)

      expect { Omni::CampaignDispatcher.new(campaign.id, adapter: adapter).call }.to raise_error(Interrupt)
      expect(row.reload).to have_attributes(status: 'sending', attempts: 1)

      row.update_columns(claimed_at: 10.minutes.ago)
      Omni::CampaignWatchdogJob.perform_now
      dispatch

      expect(row.reload.status).to eq('unknown')
      expect(row.sent_at).to be_present
      # Without the dead job's reservation, so only the row itself can count.
      Redis::Alfred.with { |conn| conn.keys('omni:budget:*').each { |key| conn.del(key) } }
      expect(Omni::CampaignPortfolioBudget.for_channel(account_id: account.id, channel_config: cfg).used).to eq(1)
      expect(WebMock).not_to have_requested(:post, send_url)
    end

    it 'does not send a row erased before its turn' do
      rows = add_recipients(2)
      stub_request(:post, send_url).to_return do |request|
        rows.last.destroy
        accepted(request)
      end

      dispatch

      expect(WebMock).to have_requested(:post, send_url).once
    end

    it 'leaves nothing pending when the campaign is cancelled in the middle of a batch' do
      add_recipients(3)
      stub_request(:post, send_url).to_return do |request|
        Omni::CampaignLifecycleService.new(campaign: Omni::Campaign.find(campaign.id), user: admin).cancel!
        accepted(request)
      end

      dispatch

      expect(campaign.recipients.order(:id).pluck(:status)).to eq(%w[sent cancelled cancelled])
      expect(WebMock).to have_requested(:post, send_url).once
    end

    it 'does not overwrite a delivery report that arrived before the HTTP answer' do
      row = add_recipients(1).first
      stub_request(:post, send_url).to_return do |request|
        Omni::CampaignRecipient.where(id: row.id).update_all(status: 'delivered', delivered_at: Time.current)
        accepted(request)
      end

      dispatch

      expect(row.reload).to have_attributes(status: 'delivered', wamid: "wamid.omni-cr:#{row.id}")
    end

    it 'treats a broken connection as unknown for that person only' do
      rows = add_recipients(2)
      stub_request(:post, send_url).to_raise(OpenSSL::SSL::SSLError).then.to_return { |request| accepted(request) }

      dispatch

      expect(rows.map { |row| row.reload.status }).to eq(%w[unknown sent])
      expect(rows.first.sent_at).to be_present
    end

    it 'pauses after five requests in a row without an answer' do
      add_recipients(7)
      stub_request(:post, send_url).to_return(status: 503, body: '')

      dispatch

      expect(WebMock).to have_requested(:post, send_url).times(5)
      expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'rate_limited')
      expect(campaign.recipients.where(status: 'pending').count).to eq(2)
    end
  end

  it 'resets a 135000 streak on delivery, not on an accepted request' do
    row = add_recipients(1).first
    campaign.update_columns(unknown_error_code: '135000', unknown_error_streak: 4)
    stub_request(:post, send_url).to_return { |request| accepted(request) }
    dispatch
    expect(campaign.reload.unknown_error_streak).to eq(4)

    Omni::CampaignStatusHandler.handle!(
      inbox: cfg.inbox, status: { 'id' => "wamid.omni-cr:#{row.id}", 'status' => 'delivered', 'timestamp' => Time.current.to_i.to_s }
    )
    expect(campaign.reload.unknown_error_streak).to eq(0)
  end

  describe 'the portfolio budget' do
    let(:other) { Account.create!(name: 'Safety WS B') }
    let(:other_cfg) { create_channel(other, phone: '+201200005902', pn_id: 'pn-safe-2') }

    it 'is shared across workspaces and counts dashboard templates saved as outgoing' do
      contact = Contact.create!(account: other, name: 'Dash Demo', phone_number: '+201200005999')
      contact_inbox = ContactInbox.create!(contact: contact, inbox: other_cfg.inbox, source_id: '201200005999')
      conversation = Conversation.create!(account: other, inbox: other_cfg.inbox, contact: contact, contact_inbox: contact_inbox)
      conversation.messages.create!(account: other, inbox: other_cfg.inbox, message_type: :outgoing, content: 'Hi',
                                    additional_attributes: { 'template_params' => { 'name' => 'promo' } })

      expect(Omni::CampaignPortfolioBudget.for_channel(account_id: account.id, channel_config: cfg).used).to eq(1)
    end

    it 'does not let two campaigns take the last place when their steps interleave' do
      budget = -> { Omni::CampaignPortfolioBudget.new(account_id: account.id, channel_config: cfg) }
      first = budget.call
      second = budget.call
      249.times { |i| first.reserve("person-#{i}") }
      # The second takes the place after the first has looked and before it writes.
      allow(first).to receive(:trimmed_count).and_wrap_original do |original, *args|
        original.call(*args).tap { expect(second.reserve('person-b')).to be(true) }
      end

      expect(first.reserve('person-a')).to be(false)
      expect(budget.call.snapshot.used).to eq(250)
    end

    it 'counts by business account while the portfolio is unknown' do
      cfg.inbox.channel.update_columns(phone_number_health: {})
      sibling = create_channel(account, phone: '+201200005903', pn_id: 'pn-safe-3')
      sibling.inbox.channel.update_columns(phone_number_health: {})
      Omni::CampaignRecipient.create!(campaign: campaign, account: account, phone_hmac: 'h-one', status: 'sent', sent_at: 1.hour.ago)

      snapshot = Omni::CampaignPortfolioBudget.for_channel(account_id: account.id, channel_config: sibling)
      expect(snapshot).to have_attributes(used: 1, limit: 250, fallback_used: true)
    end
  end

  it 'uses the portfolio a sibling number knows, without forgetting what was counted before' do
    cfg.inbox.channel.update_columns(phone_number_health: {})
    budget = -> { Omni::CampaignPortfolioBudget.new(account_id: account.id, channel_config: cfg.reload) }
    budget.call.reserve('in-flight')
    sibling = create_channel(account, phone: '+201200005904', pn_id: 'pn-safe-4')

    expect(budget.call.snapshot).to have_attributes(portfolio_id: 'pf-safe', used: 1)
    expect(Omni::CampaignPortfolioBudget.for_channel(account_id: account.id, channel_config: sibling).used).to eq(1)
  end

  it 'counts an earlier reservation at once when a second business account learns a portfolio already seeded' do
    other = create_channel(account, phone: '+201200005905', pn_id: 'pn-safe-5')
    other.inbox.channel.update_columns(
      provider_config: other.inbox.channel.provider_config.merge('business_account_id' => 'waba-two'), phone_number_health: {}
    )
    budget = ->(config) { Omni::CampaignPortfolioBudget.new(account_id: account.id, channel_config: config.reload) }
    budget.call(other).reserve('in-flight')
    budget.call(cfg).snapshot
    other.inbox.channel.update_columns(phone_number_health: cfg.inbox.channel.phone_number_health)

    expect(budget.call(other).snapshot.used).to eq(1)
  end

  it 'refuses a scheduled time in the past or without a zone' do
    ['2020-01-01T10:00:00Z', 2.days.from_now.strftime('%Y-%m-%dT%H:%M:%S')].each do |value|
      upload = Omni::CampaignAudienceUpload.create!(
        account: account, channel_config: cfg, file_name: 'a.csv', columns: %w[phone], rows: [],
        row_count: 0, valid_count: 0, skipped: {}, expires_at: 1.hour.from_now
      )
      params = { idempotency_key: SecureRandom.uuid, name: 'S', channel_id: cfg.id, template_name: 'promo',
                 language: 'en_US', audience_upload_id: upload.id, scheduled_at: value }

      expect { Omni::CampaignCreateService.new(account: account, user: admin, params: params).call }
        .to raise_error(Omni::CampaignCreateService::ValidationError, /scheduled_at/)
    end
  end

  it 'locks the upload while one campaign is made from it' do
    upload = Omni::CampaignAudienceUpload.create!(
      account: account, channel_config: cfg, file_name: 'a.csv', columns: %w[phone], rows: [],
      row_count: 0, valid_count: 0, skipped: {}, expires_at: 1.hour.from_now
    )
    params = { idempotency_key: SecureRandom.uuid, name: 'L', channel_id: cfg.id, template_name: 'promo',
               language: 'en_US', audience_upload_id: upload.id }
    sql = []
    record = ->(*, payload) { sql << payload[:sql] }

    ActiveSupport::Notifications.subscribed(record, 'sql.active_record') do
      Omni::CampaignCreateService.new(account: account, user: admin, params: params).call
    end

    expect(sql.grep(/campaign_audience_uploads.*FOR UPDATE/m)).not_to be_empty
    expect do
      Omni::CampaignCreateService.new(account: account, user: admin, params: params.merge(idempotency_key: SecureRandom.uuid)).call
    end.to raise_error(Omni::CampaignCreateService::ValidationError)
  end

  it 'holds a marketing template to a person the company blocked in WhatsApp, and says so' do
    Omni::CampaignCooldown.record_block!(account_id: account.id, phone_hmac: Omni::PhoneHmac.for_phone('+201200005998'))

    expect do
      Omni::MarketingOptOutGuard.ensure_allowed!(
        account: account, channel: cfg.inbox.channel, recipient: '201200005998', template_name: 'promo', language: 'en_US'
      )
    end.to raise_error(Omni::MarketingOptOutGuard::NotAllowedError) { |error| expect(error.code).to eq('contact_blocked') }
  end

  it 'shows an erased recipient as erased and filters the number from request logs' do
    row = add_recipients(1).first
    row.update_columns(phone_e164: nil)
    filtered = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
                                             .filter('phone_number' => '+201200005997')

    expect(Omni::CampaignSerializer.recipient(row)[:phone_masked]).to eq('erased')
    expect(filtered['phone_number']).to eq('[FILTERED]')
  end

  it 'holds the rate with a bucket of real capacity' do
    now = 1_000.0
    bucket = Omni::RedisTokenBucket.new(key: "omni:tb:test:#{SecureRandom.hex(4)}", rate: 10, clock: -> { now })
    sent = 0
    500.times do
      sent += 1 if bucket.take!.first
      now += 0.01
    end

    # No opening burst: one token, then 10 per second for 5 seconds.
    expect(sent).to be_between(45, 55)
  end
end
