# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 8 S5 (docs/phase-8-wire-contract.md): the calls omni-flows makes to omni-core.
RSpec.describe 'Internal flows API' do
  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:workspace) { Account.create!(name: 'Acme Flows Api') }
  let!(:other) { Account.create!(name: 'Other Flows Api') }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Api Web', tag: 'api_web' })
  end
  let!(:support) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Support', priority: 3, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: 'api-ai-secret', OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'api-flows-secret') do
      example.run
    end
  end

  def token(account: workspace, issuer: 'omni-flows', secret: 'api-flows-secret')
    Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: account.id, secret: secret)
  end

  def call(verb, path, params = {}, bearer: token)
    options = { headers: { 'Authorization' => "Bearer #{bearer}" } }
    options.merge!(params: params, as: :json) unless verb == :get
    public_send(verb, "/api/omni/internal/v1/flows/#{path}", **options)
    response.parsed_body
  end

  def create_conversation(inbox = web_channel.inbox, source_id: SecureRandom.hex(8))
    contact = Contact.create!(account: workspace, name: 'Sara Fake', email: "sara.#{SecureRandom.hex(3)}@example.com")
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: source_id)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: link)
  end

  def person
    user = User.create!(email: "flows.#{SecureRandom.hex(3)}@demo.local", name: 'Flow Agent',
                        password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    user
  end

  def send_items(conversation, items, batch_id: SecureRandom.hex(6))
    call(:post, 'messages', { account_id: workspace.id, conversation_id: conversation.id, run_id: 41, batch_id: batch_id,
                              items: items })
  end

  def action(conversation, key, args = {}, action_id: SecureRandom.hex(6))
    call(:post, "actions/#{key}", { account_id: workspace.id, conversation_id: conversation.id, run_id: 41,
                                    action_id: action_id, args: args })
  end

  def hello
    [{ kind: 'text', text: 'Hello' }]
  end

  def whatsapp_conversation(customer_wrote: true)
    channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: '+15550109088', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-token', 'phone_number_id' => '10088',
                         'business_account_id' => '20088', 'app_secret' => 'demo-meta-app-secret' }
    )
    templates = [
      { 'name' => 'order_update', 'language' => 'en', 'status' => 'APPROVED', 'category' => 'UTILITY',
        'components' => [{ 'type' => 'BODY', 'text' => 'Order {{1}} is ready' }] },
      { 'name' => 'big_sale', 'language' => 'en', 'status' => 'APPROVED', 'category' => 'MARKETING',
        'components' => [{ 'type' => 'BODY', 'text' => 'Sale' }] }
    ]
    channel.update_columns(message_templates: templates)
    inbox = Inbox.create!(account: workspace, name: 'Api WA', channel: channel)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'api_wa')
    conversation = create_conversation(inbox, source_id: '15550100001')
    if customer_wrote
      conversation.messages.create!(account: workspace, inbox: inbox, sender: conversation.contact, message_type: :incoming,
                                    content: 'Hi')
    end
    conversation
  end

  describe 'who may call' do
    let(:params) { { account_id: workspace.id, active: true } }

    it 'refuses every issuer but omni-flows' do
      call(:put, 'workspace', params, bearer: token(issuer: 'omni-core', secret: 'api-ai-secret'))
      expect(response).to have_http_status(:unauthorized)
      call(:put, 'workspace', params, bearer: token(issuer: 'omni-ai', secret: 'api-ai-secret'))
      expect(response).to have_http_status(:unauthorized)
      expect(Omni::FlowWorkspace.active?(workspace.id)).to be(false)
    end

    it 'checks issuer and workspace on every endpoint' do
      conversation = create_conversation
      ids = { account_id: workspace.id, conversation_id: conversation.id }
      endpoints = [[:post, 'messages', ids.merge(batch_id: 'b', items: hello)], [:post, 'conversations', ids],
                   [:post, 'actions/resolve', ids.merge(action_id: 'a')], [:put, 'workspace', params],
                   [:get, "lookups/labels?account_id=#{workspace.id}", {}]]

      endpoints.each do |verb, path, sent|
        call(verb, path, sent, bearer: token(issuer: 'omni-ai', secret: 'api-ai-secret'))
        expect(response).to have_http_status(:unauthorized), path
        call(verb, path, sent, bearer: token(account: other))
        expect(response).to have_http_status(:forbidden), path
      end
      expect(conversation.reload).to be_open
    end

    it 'refuses an account_id other than the token workspace' do
      call(:put, 'workspace', params, bearer: token(account: other))
      expect(response).to have_http_status(:forbidden)
    end

    it "never reaches another workspace's conversation" do
      conversation = create_conversation
      call(:post, 'messages', { account_id: other.id, conversation_id: conversation.id, batch_id: 'b', items: hello },
           bearer: token(account: other))
      expect(response).to have_http_status(:not_found)
      call(:post, 'actions/resolve', { account_id: other.id, conversation_id: conversation.id, action_id: 'a' },
           bearer: token(account: other))
      expect(response).to have_http_status(:not_found)
      call(:post, 'conversations', { account_id: other.id, conversation_id: conversation.id }, bearer: token(account: other))
      expect(response).to have_http_status(:not_found)
      expect(conversation.reload).to be_open
    end
  end

  describe 'PUT workspace' do
    it 'keeps what omni-flows says' do
      call(:put, 'workspace', { account_id: workspace.id, active: true, handover_timeout_sec: 90 })
      expect(Omni::FlowWorkspace.find_by!(account_id: workspace.id)).to have_attributes(active: true, handover_timeout_sec: 90)
      call(:put, 'workspace', { account_id: workspace.id, active: 'yes' })
      expect(response).to have_http_status(:unprocessable_entity)
    end
  end

  describe 'POST messages' do
    it 'posts as the flow bot, marked automated, once per batch_id' do
      conversation = create_conversation
      first = send_items(conversation, hello, batch_id: 'batch-1')
      again = send_items(conversation, hello, batch_id: 'batch-1')

      expect(again).to eq(first)
      message = Message.find(first['message_ids'].sole)
      expect(message).to have_attributes(content: 'Hello', message_type: 'outgoing', sender_type: 'AgentBot')
      expect(message.content_attributes).to include('omni_automated' => true, 'flow_run_id' => '41')
      expect(conversation.messages.outgoing.count).to eq(1)
    end

    it 'sends interactive choices on WhatsApp' do
      body = send_items(whatsapp_conversation, [{ kind: 'quick_replies', text: 'Pick', buttons: [{ title: 'Yes', payload: 'y' }] }])
      expect(Message.find(body['message_ids'].sole).content_type).to eq('input_select')
    end

    it 'refuses when a person holds the conversation, and forgets the batch_id' do
      conversation = create_conversation
      conversation.update_columns(assignee_id: person.id)
      body = send_items(conversation, hello, batch_id: 'held')

      expect(response).to have_http_status(:conflict)
      expect(body['error']).to eq('human_owns')
      expect(Omni::FlowRequest.where(key: 'held')).to be_empty
    end

    it 'refuses outside the WhatsApp reply window' do
      conversation = whatsapp_conversation(customer_wrote: false)
      expect(send_items(conversation, hello)['error']).to eq('window_closed')
      expect(conversation.messages.outgoing).to be_empty
    end

    it 'sends nothing when one item is invalid' do
      conversation = create_conversation
      body = send_items(conversation, hello + [{ kind: 'video' }])

      expect(body['error']).to eq('invalid_items')
      expect(conversation.messages.outgoing).to be_empty
    end
  end

  describe 'messages of a queue event run' do
    def post_as(conversation, system_event, items = hello)
      call(:post, 'messages', { account_id: workspace.id, conversation_id: conversation.id, run_id: 41,
                                batch_id: SecureRandom.hex(6), items: items, system_event: system_event })
    end

    def queued_conversation
      conversation = create_conversation
      Omni::RoutingEngine.new(account: workspace).route_conversation!(conversation, workgroup: support)
      conversation
    end

    it 'reaches a queued conversation that nobody holds, for the three queue events only' do
      conversation = queued_conversation

      %w[handover_timeout bot_handover out_of_working_hours].each do |event|
        expect(post_as(conversation, event)['message_ids'].size).to eq(1)
      end
      expect(send_items(conversation, hello)['error']).to eq('human_owns')
      expect(post_as(conversation, 'conversation_created')['error']).to eq('invalid_system_event')
    end

    it 'writes after a resolve only for the run the resolve started' do
      conversation = create_conversation
      conversation.resolved!

      expect(post_as(conversation, 'conversation_resolved')['message_ids'].size).to eq(1)
      expect(post_as(conversation, 'handover_timeout')['error']).to eq('human_owns')
      expect(send_items(conversation, hello)['error']).to eq('human_owns')
    end

    it 'lets only a queue event run resolve or hand over a queued conversation' do
      conversation = queued_conversation

      expect(action(conversation, 'handover')['error']).to eq('human_owns')
      expect(action(conversation, 'resolve')['error']).to eq('human_owns')
      body = call(:post, 'actions/resolve', { account_id: workspace.id, conversation_id: conversation.id, action_id: 'q1',
                                              system_event: 'handover_timeout' })
      expect(body['result']).to include('status' => 'resolved')
    end

    it 'is refused once a person is assigned' do
      conversation = queued_conversation
      conversation.update_columns(assignee_id: person.id)

      expect(post_as(conversation, 'handover_timeout')['error']).to eq('human_owns')
    end
  end

  describe 'order of a batch' do
    include ActiveJob::TestHelper

    it 'sends one job that delivers the messages in order' do
      conversation = whatsapp_conversation
      clear_enqueued_jobs
      menu = { kind: 'quick_replies', text: 'Pick', buttons: [{ title: 'Yes', payload: 'y' }] }
      ids = send_items(conversation, hello + [menu])['message_ids']

      expect(Omni::SendFlowBatchJob).to have_been_enqueued.with(ids).once
      expect(SendReplyJob).not_to have_been_enqueued

      sent = []
      allow(SendReplyJob).to receive(:perform_now) { |id| sent << id }
      Omni::SendFlowBatchJob.perform_now(ids)
      expect(sent).to eq(ids)
    end
  end

  describe 'POST actions' do
    it 'hands over once, after which the flow may no longer write' do
      conversation = create_conversation
      first = action(conversation, 'handover', { workgroup_id: support.id, note: 'Needs a person' }, action_id: 'h1')
      again = action(conversation, 'handover', { workgroup_id: support.id }, action_id: 'h1')

      expect(again).to eq(first)
      expect(first['result']).to include('status' => 'handover', 'routed' => true)
      expect(Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'bot_handover').count).to eq(1)
      expect(send_items(conversation, hello)['error']).to eq('human_owns')
      expect(action(conversation, 'resolve')['error']).to eq('human_owns')
    end

    it 'adds a label and resolves' do
      label = Omni::ConversationLabel.create!(account: workspace, title: 'Billing')
      conversation = create_conversation

      expect(action(conversation, 'add_label', { label: label.id.to_s })['result']).to include('added' => true)
      expect(action(conversation, 'resolve')['result']).to include('status' => 'resolved')
      expect(conversation.reload).to be_resolved
    end

    it 'creates one ticket per action_id, escaping the description' do
      conversation = create_conversation
      action(conversation, 'create_ticket', { title: 'Broken', description: '<b>x</b>' }, action_id: 't1')
      action(conversation, 'create_ticket', { title: 'Broken', description: '<b>x</b>' }, action_id: 't1')

      expect(Omni::Ticket.where(account_id: workspace.id).sole.description_html).not_to include('<b>')
    end

    it 'sends an approved utility template even outside the window' do
      conversation = whatsapp_conversation(customer_wrote: false)
      body = action(conversation, 'send_template', { template_name: 'order_update', language: 'en', variables: ['A1'] })

      message = Message.find(body['result']['message_id'])
      expect(message.content).to eq('Order A1 is ready')
      expect(message.additional_attributes['template_params']).to include('name' => 'order_update')
    end

    it 'refuses marketing templates, missing variables and other channels' do
      conversation = whatsapp_conversation
      expect(action(conversation, 'send_template', { template_name: 'big_sale', language: 'en' })['error'])
        .to eq('template_not_allowed')
      expect(action(conversation, 'send_template', { template_name: 'order_update', language: 'en' })['error'])
        .to eq('invalid_variables')
      expect(action(create_conversation, 'send_template', { template_name: 'order_update', language: 'en' })['error'])
        .to eq('not_whatsapp')
      expect(conversation.messages.outgoing).to be_empty
    end

    it 'knows no other action' do
      action(create_conversation, 'delete_everything')
      expect(response).to have_http_status(:not_found)
    end
  end

  describe 'POST release' do
    let!(:rule) do
      Omni::RoutingRule.create!(account: workspace, inbox: web_channel.inbox, workgroup: support, name: 'All', enabled: true)
    end

    # With an active flow a new conversation waits for the dispatcher instead of being queued.
    before { Omni::FlowWorkspace.for_account!(workspace.id).update!(active: true) }

    def customer_message(conversation)
      conversation.messages.create!(account: workspace, inbox: conversation.inbox, sender: conversation.contact,
                                    message_type: :incoming, content: 'Help')
    end

    def release(conversation, message_id, run_id: 41, account: workspace)
      call(:post, 'release', { account_id: account.id, conversation_id: conversation.id, run_id: run_id, message_id: message_id,
                               reason: 'run_failed' }, bearer: token(account: account))
    end

    def taken_by_flow(conversation, run_id: 41)
      message = customer_message(conversation)
      Omni::ConversationOwner.record!(conversation, message, 'flow', 'run_id' => run_id)
      message
    end

    def releases(conversation)
      Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'automation_dispatch')
                             .order(:id).filter_map { |e| e.metadata['reason'] }
    end

    it 'routes the message once, even after part of a reply, and refuses the run from then on' do
      conversation = create_conversation
      message = taken_by_flow(conversation)
      send_items(conversation, hello)

      expect(release(conversation, message.id)).to eq('released' => true)
      expect(release(conversation, message.id)).to eq('released' => true)
      expect(releases(conversation)).to eq(['run_failed'])
      expect(Omni::QueueEntry.where(conversation_id: conversation.id).active.count).to eq(1)
      expect(send_items(conversation, hello)['error']).to eq('human_owns')
    end

    it 'refuses late posts of the released run even when nobody could take it' do
      conversation = create_conversation
      message = taken_by_flow(conversation)
      rule.update!(enabled: false)

      expect(release(conversation, nil)).to eq('released' => true)
      expect(Omni::ConversationEvent.where(conversation_id: conversation.id).order(:id).last.metadata)
        .to include('decision' => 'none', 'message_id' => message.id)
      expect(send_items(conversation, hello)['error']).to eq('human_owns')
    end

    it 'releases nothing that a person, a resolve or a later decision already took' do
      held = create_conversation
      message = taken_by_flow(held)
      held.update_columns(assignee_id: person.id)
      expect(release(held, message.id)).to eq('released' => false)

      resolved = create_conversation
      message = taken_by_flow(resolved)
      resolved.resolved!
      expect(release(resolved, message.id)).to eq('released' => false)

      moved_on = create_conversation
      message = taken_by_flow(moved_on)
      Omni::ConversationOwner.record!(moved_on, customer_message(moved_on), 'ai_agent')
      expect(release(moved_on, message.id)).to eq('released' => false)
      expect([held, resolved, moved_on].flat_map { |c| releases(c) }).to be_empty
    end

    it 'is closed to other issuers and workspaces' do
      conversation = create_conversation
      call(:post, 'release', { account_id: workspace.id, conversation_id: conversation.id, run_id: 41 },
           bearer: token(issuer: 'omni-ai', secret: 'api-ai-secret'))
      expect(response).to have_http_status(:unauthorized)
      call(:post, 'release', { account_id: workspace.id, conversation_id: conversation.id, run_id: 41 },
           bearer: token(account: other))
      expect(response).to have_http_status(:forbidden)
      release(conversation, nil, account: other)
      expect(response).to have_http_status(:not_found)
    end
  end

  describe 'POST conversations' do
    it "loads a contact's open conversation on a channel, or starts one" do
      conversation = create_conversation
      params = { account_id: workspace.id, contact_id: conversation.contact_id, inbox_id: conversation.inbox_id }

      expect(call(:post, 'conversations', params)).to include('conversation_id' => conversation.id, 'channel' => 'web_chat')
      conversation.resolved!
      expect(call(:post, 'conversations', params)['conversation_id']).not_to eq(conversation.id)
    end
  end

  describe 'GET lookups' do
    it "lists only the workspace's records" do
      Omni::ConversationLabel.create!(account: other, title: 'Foreign')

      expect(call(:get, "lookups/workgroups?account_id=#{workspace.id}")['items']).to eq([{ 'id' => support.id, 'name' => 'Support' }])
      expect(call(:get, "lookups/channels?account_id=#{workspace.id}")['items'].pluck('id')).to eq([web_channel.id])
      expect(call(:get, "lookups/labels?account_id=#{workspace.id}")['items']).to eq([])
      call(:get, "lookups/users?account_id=#{workspace.id}")
      expect(response).to have_http_status(:not_found)
    end
  end
end
