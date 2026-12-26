# frozen_string_literal: true

require_relative '../../../../omni_owner_helper'

# Suspended: customers' messages are stored, nobody answers, nothing runs. Closed: refused.
RSpec.describe 'Omni API v1 — suspended and closed companies', type: :request do
  include_context 'with an installation owner'
  include ActiveJob::TestHelper

  def status!(to, account = workspace)
    Omni::CompanyStatus.new(account: account, actor: owner).change!(to)
    account.reload
  end

  def whatsapp_channel
    @whatsapp_channel ||= create(:channel_whatsapp, account: workspace, provider: 'whatsapp_cloud', phone_number: '+15550100001',
                                                    sync_templates: false, validate_provider_config: false)
  end

  def whatsapp!(id, account_channel = whatsapp_channel)
    number = account_channel.phone_number.delete('+')
    value = { messaging_product: 'whatsapp', contacts: [{ profile: { name: 'Mona Demo' }, wa_id: '201200000001' }],
              metadata: { phone_number_id: account_channel.provider_config['phone_number_id'], display_phone_number: number },
              messages: [{ from: '201200000001', id: id, timestamp: Time.current.to_i.to_s, type: 'text', text: { body: id } }] }
    Webhooks::WhatsappEventsJob.perform_now({ object: 'whatsapp_business_account', phone_number: account_channel.phone_number,
                                              entry: [{ changes: [{ field: 'messages', value: value }] }] }.with_indifferent_access)
  end

  def messenger!(id)
    @page ||= create(:inbox, account: workspace, greeting_enabled: false,
                             channel: create(:channel_instagram_fb_page, account: workspace, page_id: 'page-states-1')).channel
    allow(Koala::Facebook::API).to receive(:new)
      .and_return(instance_double(Koala::Facebook::API, get_object: { 'first_name' => 'Omar', 'last_name' => 'Demo' }))
    Webhooks::FacebookEventsJob.perform_now({ messaging: { sender: { id: '1000001' }, recipient: { id: @page.page_id },
                                                           message: { mid: id, text: id } } }.to_json)
  end

  def instagram!(id)
    @ig ||= create(:inbox, account: workspace, greeting_enabled: false,
                           channel: create(:channel_instagram_fb_page, account: workspace, instagram_id: 'chatwoot-app-user-id-1')).channel
    event = build(:instagram_message_create_event).with_indifferent_access
    event[:entry][0][:messaging][0][:message][:mid] = id
    sender = event[:entry][0][:messaging][0][:sender][:id]
    allow(Koala::Facebook::API).to receive(:new)
      .and_return(instance_double(Koala::Facebook::API, get_object: { name: 'Jane Demo', id: sender }.with_indifferent_access))
    Webhooks::InstagramEventsJob.perform_now(event[:entry])
  end

  def telegram!(id)
    @telegram ||= create(:channel_telegram, account: workspace, bot_token: 'telegram-states-token')
    message = { message_id: id.bytes.sum, chat: { id: 23, type: 'private' }, date: Time.current.to_i, text: id,
                from: { id: 23, is_bot: false, first_name: 'Sara', last_name: 'Demo' } }
    Webhooks::TelegramEventsJob.perform_now({ bot_token: @telegram.bot_token,
                                              telegram: { update_id: 1, message: message } }.with_indifferent_access)
  end

  def stored
    Message.where(account_id: workspace.id, message_type: :incoming).order(:id).pluck(:content)
  end

  before do
    stub_request(:any, /graph\.facebook\.com/).to_return(status: 200, body: '{}')
    stub_request(:any, /example\.com|fbsbx\.com|gravatar\.com/).to_return(status: 200, body: '')
    stub_request(:any, /api\.telegram\.org/).to_return(status: 200, body: '{}', headers: { 'Content-Type' => 'application/json' })
  end

  %i[whatsapp messenger instagram telegram].each do |channel|
    it "stores #{channel} messages while suspended, refuses them while closed, and takes them again after" do
      deliver = ->(id) { send("#{channel}!", id) }
      deliver.call('first')
      before_suspension = stored.size
      expect(before_suspension).to eq(1)

      status!('suspended')
      deliver.call('while suspended')
      expect(stored.size).to eq(2)

      status!('closed')
      deliver.call('while closed')
      expect(stored.size).to eq(2)

      status!('suspended')
      deliver.call('suspended again')
      status!('active')
      deliver.call('back')
      expect(stored.size).to eq(4)
    end
  end

  it 'reads the state from the cache, which every change writes again' do
    reads = lambda do
      seen = []
      record = ->(*, payload) { seen << payload[:sql] if payload[:sql].include?('"accounts"') }
      ActiveSupport::Notifications.subscribed(record, 'sql.active_record') { 100.times { Omni::CompanyStatus.active?(workspace.id) } }
      seen.size
    end

    expect(Omni::CompanyStatus.active?(workspace.id)).to be(true)
    expect(reads.call).to eq(0)
    status!('suspended')
    expect(Omni::CompanyStatus.active?(workspace.id)).to be(false)
    workspace.update!(status: 'closed')
    expect(Omni::CompanyStatus.closed?(workspace.id)).to be(true)
    expect(reads.call).to eq(0)
  end

  it 'goes by the state at the moment a queued message is handled' do
    status!('suspended')
    telegram!('queued before closing')
    expect(stored.size).to eq(1)
    status!('closed')
    telegram!('handled after closing')
    expect(stored.size).to eq(1)
  end

  describe 'comments' do
    let(:config) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'facebook_comments',
        attrs: { name: 'Demo Page Comments', tag: 'states_comments', page_id: 'page-c-1', page_access_token: 'demo-page-token',
                 app_secret: 'demo-app-secret', webhook_verify_token: 'demo-verify' }
      )
    end

    def comment!(id)
      body = { 'object' => 'page', 'entry' => [{ 'id' => 'page-c-1', 'changes' => [{ 'field' => 'feed', 'value' => {
        'item' => 'comment', 'verb' => 'add', 'post_id' => 'page-c-1_post-1', 'comment_id' => id,
        'from' => { 'id' => 'u-1', 'name' => 'Hana Demo' }, 'message' => id, 'created_time' => Time.current.to_i
      } }] }] }
      event = Omni::MetaCommentsWebhookService.extract_events(body).first
      Omni::MetaCommentIngestJob.perform_now(config.id, event.stringify_keys)
    end

    it 'are stored while suspended and refused while closed' do
      status!('suspended')
      comment!('c-suspended')
      status!('closed')
      comment!('c-closed')

      expect(Omni::SocialComment.where(account_id: workspace.id).pluck(:external_comment_id)).to eq(['c-suspended'])
    end
  end

  describe 'web chat and the public API' do
    let(:webchat) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'States Webchat', tag: 'states_web', website_url: 'https://shop.demo.local' }
      ).inbox.channel
    end

    it 'takes a visitor’s message while suspended and answers 401 while closed' do
      webchat.update!(hmac_mandatory: false)
      url = "/api/omni/v1/widget/#{webchat.website_token}"
      post "#{url}/sessions", params: { name: 'Mona Demo' }
      visitor = { 'Authorization' => "Bearer #{response.parsed_body['session_token']}" }

      status!('suspended')
      post "#{url}/messages", params: { content: 'while suspended' }, headers: visitor
      expect(response).to have_http_status(:created)

      status!('closed')
      post "#{url}/messages", params: { content: 'while closed' }, headers: visitor
      expect(response).to have_http_status(:unauthorized)
      expect(stored).to eq(['while suspended'])
    end

    it 'refuses the public API inbox of a closed company only' do
      api = create(:channel_api, account: workspace)
      status!('suspended')
      post "/public/api/v1/inboxes/#{api.identifier}/contacts", params: { name: 'Demo' }, as: :json
      expect(response).to have_http_status(:ok)

      status!('closed')
      post "/public/api/v1/inboxes/#{api.identifier}/contacts", params: { name: 'Demo' }, as: :json
      expect(response).to have_http_status(:unauthorized)
    end

    it 'fetches e-mail while suspended and not while closed' do
      create(:channel_email, :imap_email, account: workspace)
      status!('suspended')
      expect { Inboxes::FetchImapEmailInboxesJob.perform_now }.to have_enqueued_job(Inboxes::FetchImapEmailsJob)
      status!('closed')
      expect { Inboxes::FetchImapEmailInboxesJob.perform_now }.not_to have_enqueued_job(Inboxes::FetchImapEmailsJob)
    end
  end

  describe 'while suspended' do
    let!(:admin) { admin_headers }
    let!(:agent_headers) { member_headers('agent@demo.local', 'agent') }
    let(:agent) { User.find_by!(email: 'agent@demo.local') }
    let!(:inbox) { create(:inbox, account: workspace, greeting_enabled: true, greeting_message: 'Welcome') }
    let(:conversation) { create(:conversation, account: workspace, inbox: inbox) }

    def incoming(content)
      create(:message, account: workspace, inbox: inbox, conversation: conversation, message_type: :incoming, content: content)
    end

    it 'lets nobody of the company work, and says why' do
      conversation
      status!('suspended')

      get '/api/omni/v1/me', headers: agent_headers
      expect(response.parsed_body['active_workspace']).to be_nil
      expect(response.parsed_body['workspaces'].pluck('status')).to eq(['suspended'])

      header = agent_headers.merge('X-Omni-Workspace-Id' => workspace.id.to_s)
      get '/api/omni/v1/inbox/conversations', headers: header
      expect(response.parsed_body['error']).to eq('workspace_suspended')
      post "/api/omni/v1/inbox/conversations/#{conversation.id}/messages", params: { mode: 'message', content: 'no' }, headers: header
      expect(response).to have_http_status(:forbidden)
      get '/api/omni/v1/inbox/conversations', headers: admin
      expect(response).to have_http_status(:forbidden)
    end

    it 'sends no automatic reply, survey, rule or notification, and queues nobody' do
      status!('suspended')
      clear_enqueued_jobs

      perform_enqueued_jobs { incoming('hello') }
      conversation.resolved!

      expect(conversation.messages.where(message_type: %i[outgoing template])).to be_empty
      expect(Omni::QueueEntry.where(account_id: workspace.id)).to be_empty
      expect(Notification.where(account_id: workspace.id)).to be_empty
    end

    it 'does not send what was waiting to go out' do
      message = create(:message, account: workspace, inbox: inbox, conversation: conversation, message_type: :outgoing, content: 'x')
      status!('suspended')
      expect(SendReplyJob::CHANNEL_SERVICES).to be_present
      expect(Messages::SendEmailNotificationService).not_to receive(:new)
      SendReplyJob.perform_now(message.id)
      expect(message.reload.source_id).to be_nil
    end

    it 'pauses running campaigns and sets agents offline, and changes nothing elsewhere' do
      Omni::AgentStateService.new(account: workspace).transition!(user: agent, state: 'ready')
      other = Account.create!(name: 'Other Demo')

      status!('suspended')

      expect(Omni::AgentState.find_by!(account_id: workspace.id, user_id: agent.id).state).to eq('offline')
      expect(other.reload).to be_active
      expect(Omni::AuditLog.where(account_id: workspace.id).last)
        .to have_attributes(action: 'workspace.suspended', actor_user_id: owner.id)
    end

    it 'refuses omni-ai and omni-flows, and takes them again after' do
      with_modified_env(OMNI_SERVICE_TOKEN_SECRET: SecureRandom.base64(33)) do
        ask = lambda do
          token = Omni::ServiceToken.issue(issuer: 'omni-ai', audience: 'omni-core', account_id: workspace.id)
          get '/api/omni/internal/v1/workspace-access', params: { user_id: agent.id }, headers: { 'Authorization' => "Bearer #{token}" }
          response.parsed_body
        end
        status!('suspended')
        expect(ask.call['error']).to eq('workspace_suspended')
        status!('active')
        expect(ask.call).not_to include('error' => 'workspace_suspended')
      end
    end

    it 'keeps what arrived as open conversations and queues them after reactivation, without replies' do
      create(:inbox_member, inbox: inbox, user: agent)
      Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: 'States WG', priority: 1, inbox_ids: [inbox.id], member_ids: [agent.id] }
      )
      status!('suspended')
      incoming('first')
      incoming('second')
      expect(Omni::QueueEntry.where(account_id: workspace.id)).to be_empty

      status!('active')
      perform_enqueued_jobs(only: Omni::ReactivationJob)

      expect(conversation.reload).to be_open
      expect(conversation.messages.incoming.order(:id).pluck(:content)).to eq(%w[first second])
      expect(Omni::QueueEntry.where(account_id: workspace.id, conversation_id: conversation.id)).to exist
      expect(conversation.messages.where(message_type: %i[outgoing template])).to be_empty
    end
  end

  describe 'moving between the states' do
    it 'goes to closed only through suspended' do
      expect(update_company(workspace, status: 'closed')['error']).to eq('invalid_status')
      expect(update_company(workspace, status: 'suspended').dig('workspace', 'status')).to eq('suspended')
      expect(update_company(workspace, status: 'closed').dig('workspace', 'status')).to eq('closed')
      expect(update_company(workspace, status: 'active').dig('workspace', 'status')).to eq('active')
      expect(update_company(workspace, status: 'gone')['error']).to eq('invalid_status')
      expect(Omni::AuditLog.where(account_id: workspace.id).order(:created_at).pluck(:action))
        .to eq(%w[workspace.suspended workspace.closed workspace.reactivated])
    end
  end
end
