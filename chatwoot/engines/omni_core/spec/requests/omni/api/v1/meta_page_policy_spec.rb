# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'
require_relative '../../../../meta_webhook_helper'

# mi-2: Meta's warnings about a Page reach the admins, and a block stops what the product sends by itself.
RSpec.describe 'Meta\'s policy events about a Page', type: :request do
  include MetaWebhookHelper

  let(:account) { Account.create!(name: 'Policy demo') }
  let(:page_id) { 'page-policy' }
  let(:secret) { 'installation-secret' }
  let!(:messenger) { connect('messenger', page_id, account: account) }

  around { |example| with_modified_env(FB_APP_SECRET: secret) { example.run } }

  def policy(action, at: 1)
    meta_body('page', page_id, messaging: [{ recipient: { id: page_id }, timestamp: at,
                                             policy_enforcement: { action: action, reason: 'The page sent too many messages' }.compact }])
  end

  def integrity(status, at: 1, **more)
    meta_body('page', page_id, messaging: [{ timestamp: at, status: status, **more }])
  end

  def alerts = Omni::AuditLog.alerts.where(account_id: account.id).order(:id).map { |row| [row.action, row.metadata['action']] }

  it 'rings the bell once for a warning, at the address Messenger uses' do
    2.times { expect(post_signed('/bot', policy('warning'), secret)).to have_http_status(:ok) }

    expect(alerts).to eq([['meta.page_policy_enforcement', 'warning']])
    expect(messenger.reload).not_to be_meta_blocked
    expect(Omni::AuditLog.last.metadata).to include('channel' => messenger.inbox.name)
  end

  it 'stops rules, flows and the AI Agent on a blocked Page until Meta lifts it, and tells the admins once' do
    comments = connect('facebook_comments', page_id, account: account, secret: secret)
    post_signed('/bot', policy('block'), secret)

    expect([messenger, comments].map { |config| config.reload.meta_blocked? }).to eq([true, true])
    expect(alerts).to eq([['meta.page_policy_enforcement', 'block']])
    allow(Omni::FlowWorkspace).to receive(:active?).and_return(true)
    expect(Omni::InboundDispatcher.flows?(account.id, messenger.inbox_id)).to be(false)
    conversation = Conversation.new(account: account, inbox: messenger.inbox)
    client = instance_double(Omni::AiServiceClient, inbox_agent: { 'is_active' => true, 'agent_id' => 1, 'routing_percentage' => 100 })
    allow(Omni::AiChannelRuntime).to receive(:enabled?).and_return(true)
    expect(Omni::AiChannelRuntime.assignment_for(conversation, client: client)).to be_nil

    post_signed('/bot', policy('unblock', at: 2), secret)

    expect(messenger.reload).not_to be_meta_blocked
    expect(Omni::InboundDispatcher.flows?(account.id, messenger.inbox_id)).to be(true)
    expect(Omni::AiChannelRuntime.assignment_for(conversation, client: client)).to be_present
    expect(alerts.size).to eq(1)
  end

  it 'skips a comment rule and marks an automatic reply on a blocked Page without asking Meta' do
    comments = connect('facebook_comments', page_id, account: account, secret: secret)
    Omni::WorkspaceSetting.find_or_create_by!(account: account).update!(comment_rules_enabled: true)
    Omni::CommentRule.create!(account: account, name: 'Any', enabled: true, channel_config_ids: [comments.id], private_message: 'Hi')
    Omni::ChannelConfig.update_all(meta_blocked_at: Time.current)
    body = meta_body('page', page_id, changes: [page_comment('c-1')]).deep_stringify_keys
    event = Omni::MetaCommentsWebhookService.extract_events(body).first
    perform_enqueued_jobs(only: Omni::CommentRuleSendJob) { Omni::MetaCommentIngestJob.perform_now(comments.id, event.stringify_keys) }
    expect(Omni::CommentRuleRun.last).to have_attributes(status: 'skipped', reason: 'page_refused')

    post_signed('/bot', meta_body('page', page_id, messaging: [page_message(page_id, 'mid.1')]), secret)
    conversation = messenger.inbox.conversations.last
    bot = AgentBot.create!(account: account, name: 'Bot')
    by_bot, by_person = [bot, nil].map do |sender|
      sender ||= User.create!(name: 'Sales', email: 'policy.sales@demo.local', password: 'Password123!')
      conversation.messages.create!(account: account, inbox: messenger.inbox, message_type: :outgoing, content: 'Hi', sender: sender)
    end
    [by_bot, by_person].each { |message| Facebook::SendOnFacebookService.new(message: message).perform }

    expect(by_bot.reload).to have_attributes(status: 'failed', external_error: 'meta_page_blocked')
    expect(a_request(:post, %r{/me/messages})).to have_been_made.once
  end

  it 'reads the newer business_integrity event, with its end date' do
    ends = 2.days.from_now.to_i
    restriction = { feature: 'page_messaging', status: 'RESTRICTED', expiration_time: ends }
    post_signed('/bot', integrity('restricted', restrictions: [restriction]), secret)

    expect(messenger.reload).to be_meta_blocked
    expect(messenger.meta_blocked_until.to_i).to eq(ends)
    travel_to(3.days.from_now) { expect(messenger).not_to be_meta_blocked }

    post_signed('/bot', integrity('ok', restrictions: [{ feature: 'page_messaging', status: 'UNRESTRICTED' }]), secret)
    expect(messenger.reload).not_to be_meta_blocked
  end

  it 'stops for a restriction of messages only, and shows any other' do
    lifted = { feature: 'page_messaging_api', status: 'UNRESTRICTED' }
    read_only = { feature: 'page_read_only', status: 'RESTRICTED' }
    post_signed('/bot', integrity('restricted', restrictions: [read_only], at: 10), secret)
    expect(messenger.reload).not_to be_meta_blocked
    expect(Omni::AuditLog.alerts.last.metadata).to include('action' => 'restricted', 'restriction' => 'page_read_only')

    post_signed('/bot', integrity('restricted', restrictions: [read_only, lifted.merge(status: 'RESTRICTED')], at: 20), secret)
    expect(messenger.reload).to be_meta_blocked
    post_signed('/bot', integrity('restricted', restrictions: [read_only, lifted], at: 30), secret)
    expect(messenger.reload).not_to be_meta_blocked
  end

  it 'shows an event it does not know, and does not stop for it' do
    post_signed('/bot', integrity('under_watch', violations: [{ type: 'SPAM' }]), secret)

    expect(messenger.reload).not_to be_meta_blocked
    expect(alerts).to eq([['meta.page_policy_enforcement', 'warning']])
    expect(Omni::AuditLog.last.metadata['restriction']).to eq('under_watch')
  end

  it 'does not let an event that comes late undo a newer one' do
    post_signed('/bot', policy('block', at: 1_700_000_005_000), secret)
    post_signed('/bot', policy('unblock', at: 1_700_000_001_000), secret)
    expect(messenger.reload).to be_meta_blocked

    # Seconds here, milliseconds there.
    post_signed('/bot', integrity('ok', restrictions: [], at: 1_700_000_004), secret)
    expect(messenger.reload).to be_meta_blocked
    post_signed('/bot', integrity('ok', restrictions: [], at: 1_700_000_006), secret)
    expect(messenger.reload).not_to be_meta_blocked
  end

  it 'stops for a block that comes after a newer warning' do
    post_signed('/bot', policy('warning', at: 1_700_000_005_000), secret)
    post_signed('/bot', policy('block', at: 1_700_000_001_000), secret)

    expect(messenger.reload).to be_meta_blocked
  end

  it 'takes the event at the comment address too, and only from the app of that channel' do
    connect('facebook_comments', page_id, account: account, secret: 'own-secret')
    post_signed('/api/omni/v1/webhooks/meta/comments', policy('block'), 'forged')
    expect(response).to have_http_status(:unauthorized)

    post_signed('/api/omni/v1/webhooks/meta/comments', policy('block'), 'own-secret')
    expect(response).to have_http_status(:ok)
    expect(alerts).to eq([['meta.page_policy_enforcement', 'block']])
    expect(messenger.reload).not_to be_meta_blocked # its app is the installation's, which did not sign this
  end

  it 'rings the bell for a rule Meta made us pause' do
    Omni::AuditLog.record!(action: 'comment_rule.paused', account_id: account.id, metadata: { code: '368' })

    expect(alerts).to eq([['comment_rule.paused', nil]])
  end
end
