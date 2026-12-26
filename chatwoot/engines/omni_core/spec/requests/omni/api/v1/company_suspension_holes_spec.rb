# frozen_string_literal: true

require_relative '../../../../omni_owner_helper'

# Ways a company that is not active could still act, found by review.
RSpec.describe 'Omni API v1 — nothing runs for a company that is not active', type: :request do
  include_context 'with an installation owner'
  include ActiveJob::TestHelper
  include ActiveSupport::Testing::TimeHelpers

  let!(:agent_headers) { member_headers('agent@demo.local', 'agent') }
  let(:agent) { User.find_by!(email: 'agent@demo.local') }
  let!(:inbox) { create(:inbox, account: workspace, greeting_enabled: false) }
  let(:conversation) { create(:conversation, account: workspace, inbox: inbox) }

  def status!(to, account = workspace)
    Omni::CompanyStatus.new(account: account, actor: owner).change!(to)
    account.reload
  end

  def broadcasts
    seen = []
    allow(ActionCable.server).to receive(:broadcast) { |stream, message| seen << [stream, message[:event]] }
    yield
    seen
  end

  describe 'live connections' do
    it 'closes the connections of the company’s people' do
      stream = RoomChannel.account_user_stream(workspace.id, agent.id)
      seen = broadcasts { status!('suspended') }
      expect(seen).to include([stream, 'account.suspended'])
    end

    it 'broadcasts to no person, and still to the customer’s widget' do
      contact_token = conversation.contact_inbox.pubsub_token
      tokens = [agent.pubsub_token, contact_token, "account_#{workspace.id}"]
      status!('suspended')
      seen = broadcasts { ActionCableBroadcastJob.perform_now(tokens, 'message.created', { account_id: workspace.id }) }
      expect(seen.map(&:first)).to eq([contact_token])
    end
  end

  describe 'the cached state' do
    it 'is forgotten when it cannot be written, so the old one does not stay' do
      expect(Omni::CompanyStatus.active?(workspace.id)).to be(true)
      allow(Redis::Alfred).to receive(:set).and_raise(Redis::CannotConnectError)
      status!('suspended')
      expect(Omni::CompanyStatus.active?(workspace.id)).to be(false)
    end

    it 'is written and announced again when the owner repeats the step' do
      status!('suspended')
      Redis::Alfred.set("omni:company_state:#{workspace.id}", 'active')
      seen = broadcasts { status!('suspended') }
      expect(Omni::CompanyStatus.active?(workspace.id)).to be(false)
      expect(seen).to include([RoomChannel.account_user_stream(workspace.id, agent.id), 'account.suspended'])
    end
  end

  it 'pauses a campaign that waits for the daily limit, so it does not resume by itself' do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    channel = Channel::Whatsapp.create!(account: workspace, phone_number: '+15550100009', provider: 'whatsapp_cloud',
                                        provider_config: { 'api_key' => 'tok', 'phone_number_id' => 'pn-h', 'business_account_id' => 'w',
                                                           'app_secret' => 's' })
    wa = Inbox.create!(account: workspace, name: 'WA Holes', channel: channel)
    config = Omni::ChannelConfig.create!(account: workspace, inbox: wa, channel_kind: 'whatsapp_cloud', tag: 'h_1', brand_label: 'h_1')
    campaign = Omni::Campaign.create!(account: workspace, channel_config: config, inbox: wa, creator: agent, name: 'Waiting',
                                      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
                                      idempotency_key: SecureRandom.uuid, status: 'paused', pause_reason: 'daily_limit')

    status!('suspended')

    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'workspace_suspended')
  end

  it 'runs no webhook, bot or campaign message for the widget’s own events' do
    status!('suspended')
    contact_inbox = conversation.contact_inbox
    event = Events::Base.new('webwidget_triggered', Time.zone.now, contact_inbox: contact_inbox, event_info: { campaign_id: 1 })
    create(:webhook, account: workspace, inbox: inbox, subscriptions: ['webwidget_triggered'])
    expect(Campaigns::CampaignConversationBuilder).not_to receive(:new)

    expect { WebhookListener.instance.webwidget_triggered(event) }.not_to have_enqueued_job(WebhookJob)
    CampaignListener.instance.campaign_triggered(event)
  end

  it 'runs no delayed automation rule' do
    row = create(:automation_rule_pending_execution, due_at: 1.minute.ago)
    row.account.enable_features!('delayed_automations')
    status!('suspended', row.account)
    expect(AutomationRules::ActionService).not_to receive(:new)

    AutomationRules::ProcessPendingExecutionJob.perform_now(row)

    expect(row.reload).to be_skipped
  end

  it 'sends no transcript from the widget' do
    web = create(:channel_widget, account: workspace)
    contact_inbox = create(:contact_inbox, contact: create(:contact, account: workspace, email: 'c@example.test'), inbox: web.inbox)
    create(:conversation, account: workspace, inbox: web.inbox, contact: contact_inbox.contact, contact_inbox: contact_inbox)
    token = Widget::TokenService.new(payload: { source_id: contact_inbox.source_id, inbox_id: web.inbox.id }).generate_token
    status!('suspended')
    expect(ConversationReplyMailer).not_to receive(:with)

    post '/api/v1/widget/conversations/transcript', params: { website_token: web.website_token, email: 'x@example.test' },
                                                    headers: { 'X-Auth-Token' => token }, as: :json

    expect(response).to have_http_status(:forbidden)
  end

  it 'marks a reply that was queued before the suspension as failed, with a reason' do
    sms = create(:channel_sms, account: workspace)
    message = create(:message, account: workspace, inbox: sms.inbox, message_type: :outgoing, content: 'x',
                               conversation: create(:conversation, account: workspace, inbox: sms.inbox))
    status!('suspended')

    SendReplyJob.perform_now(message.id)

    expect(message.reload).to be_failed
    expect(message.external_error).to eq('Account Suspended')
  end

  it 'settles the late SLA clocks before anyone can see the company as active' do
    status!('suspended')
    seen = []
    allow(Omni::Sla::Sweep).to receive(:settle_silently) { seen << workspace.class.find(workspace.id).status }

    status!('active')

    expect(seen).to eq(['suspended'])
  end

  describe 'time of the suspension' do
    it 'does not count towards auto-resolve' do
      workspace.update!(auto_resolve_after: 60)
      status!('suspended')
      travel_to(2.hours.from_now) do
        status!('active')
        expect { Account::ConversationsResolutionSchedulerJob.perform_now }.not_to have_enqueued_job(Conversations::ResolutionJob)
      end
      travel_to(4.hours.from_now) do
        expect { Account::ConversationsResolutionSchedulerJob.perform_now }.to have_enqueued_job(Conversations::ResolutionJob)
      end
    end

    it 'does not count for the inactivity warning' do
      web = Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Quiet', tag: 'quiet_h' })
      web.update!(inactivity_settings: Omni::ChannelConfig.inactivity_from(
        { 'enabled' => true, 'warning_after_minutes' => 10, 'warning_text' => 'Still there?', 'close_after_minutes' => 5 },
        web.inactivity_settings
      ))
      talk = create(:conversation, account: workspace, inbox: web.inbox)
      create(:message, account: workspace, inbox: web.inbox, conversation: talk, message_type: :incoming, sender: talk.contact,
                       content: 'Hi')
      create(:message, account: workspace, inbox: web.inbox, conversation: talk, message_type: :outgoing, content: 'Yes?',
                       sender: Omni::FlowWorkspace.bot_for!(workspace))
      status!('suspended')

      travel_to(1.day.from_now) do
        status!('active')
        Omni::InactivitySweep.run
        expect(talk.messages.where(message_type: :template)).to be_empty
      end
      travel_to(1.day.from_now + 11.minutes) do
        Omni::InactivitySweep.run
        expect(talk.messages.where(message_type: :template).pluck(:content)).to eq(['Still there?'])
      end
    end
  end

  describe 'the owner’s Admin invitation' do
    let(:url) { "#{installation_url.delete_suffix('/workspaces')}/workspaces/#{workspace.id}/admin-invitations" }

    before { allow(Omni::InvitationActions).to receive(:copy_link_refused?).and_return(false) }

    it 'is refused once the company has an active Admin' do
      admin_headers
      post url, params: { name: 'Second', email: 'owner.second@demo.local' }, headers: owner_headers, as: :json

      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['error']).to eq('admin_exists')
      expect(Omni::Invitation.count).to eq(0)
    end

    it 'stops working when another Admin accepted first' do
      post url, params: { name: 'Second', email: 'owner.second@demo.local' }, headers: owner_headers, as: :json
      token = response.parsed_body['link'].split('#').last
      admin_headers

      expect(Omni::Invitation.find_by_token(token)).to be_nil
    end
  end

  it 'counts the channel limit again under the workspace lock' do
    Omni::License.for_account(workspace.id).tap { |license| license.update!(max_channels: 1) }
    # Free when first asked, taken by the time the lock is held.
    answers = [false, true]
    allow_any_instance_of(Omni::License).to receive(:channels_full?) { answers.shift }

    expect { Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Two', tag: 'two' }) }
      .to raise_error(Omni::ChannelProvisioner::LimitExceededError)
    expect(Omni::ChannelConfig.where(account_id: workspace.id)).to be_empty
  end

  it 'refuses the sales orders API' do
    key = Omni::WorkspaceSetting.find_or_create_by!(account: workspace).generate_sales_api_key!
    status!('suspended')

    post '/api/omni/v1/sales-orders', params: { external_order_id: 'o-1' }, headers: { 'X-Omni-Api-Key' => key }, as: :json

    expect(response).to have_http_status(:forbidden)
    expect(response.parsed_body['error']).to eq('workspace_suspended')
  end

  it 'checks the seat again when an expired invitation is sent again' do
    allow(Omni::InvitationActions).to receive(:copy_link_refused?).and_return(false)
    invite('late@demo.local')
    invitation = invitation_for('late@demo.local')
    invitation.update_columns(expires_at: 1.minute.ago, last_sent_at: 1.hour.ago)
    Omni::License.for_account(workspace.id).tap do |license|
      license.update!(max_users: Omni::WorkspaceMembership.active.where(account_id: workspace.id).count)
    end

    post "/api/omni/v1/invitations/#{invitation.id}/resend", headers: admin_headers_again, as: :json

    expect(response.parsed_body['error']).to eq('seats_limit_reached')
  end

  def admin_headers_again
    person_headers('inviter@demo.local', workspace_id: workspace.id, 'name' => 'Inviter Demo')
  end

  it 'does not store mail that was sent while the company was closed' do
    status!('suspended')
    travel_to(2.days.ago) { status!('closed') }
    travel_to(1.day.ago) { status!('suspended') }

    expect(Omni::CompanyStatus.closed_at?(workspace.id, 36.hours.ago)).to be(true)
    expect(Omni::CompanyStatus.closed_at?(workspace.id, 1.hour.ago)).to be(false)

    email = create(:channel_email, :imap_email, account: workspace)
    mail = Mail.new(from: 'c@example.test', to: email.email, subject: 'closed', body: 'x', date: 36.hours.ago,
                    message_id: '<closed@example.test>')
    expect(Imap::ImapMailbox).not_to receive(:new)
    Inboxes::FetchImapEmailsJob.new.send(:process_mail, mail, email)
  end

  it 'answers omni-flows and omni-ai whether the company is active' do
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: SecureRandom.base64(33)) do
      ask = lambda do
        token = Omni::ServiceToken.issue(issuer: 'omni-ai', audience: 'omni-core', account_id: workspace.id)
        get '/api/omni/internal/v1/workspace-state', headers: { 'Authorization' => "Bearer #{token}" }
        response.parsed_body
      end
      expect(ask.call).to eq('account_id' => workspace.id, 'active' => true)
      status!('suspended')
      expect(ask.call).to eq('account_id' => workspace.id, 'active' => false)
    end
  end
end
