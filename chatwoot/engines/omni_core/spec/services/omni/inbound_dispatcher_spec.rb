# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Phase 8 S5 (design section 9): who answers a customer message, in a fixed order, once per
# message, one message at a time per conversation.
RSpec.describe Omni::InboundDispatcher do
  include ActiveSupport::Testing::TimeHelpers

  let!(:workspace) { Account.create!(name: 'Acme Dispatch') }
  let(:ai_url) { 'http://omni-ai.test' }
  let(:flows_url) { 'http://omni-flows.test' }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Dispatch Web', tag: 'dispatch_web' })
  end
  let(:inbox) { web_channel.inbox }
  let!(:support) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Support', priority: 3, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
  end
  let!(:rule) { Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: support, name: 'All', enabled: true) }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: 'dispatch-ai-secret', OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'dispatch-flows-secret',
                      OMNI_AI_ENABLED: 'true', OMNI_AI_URL: ai_url, OMNI_FLOWS_URL: flows_url) { example.run }
  end

  def activate_flows!
    Omni::FlowWorkspace.for_account!(workspace.id).update!(active: true)
  end

  def create_conversation
    contact = Contact.create!(account: workspace, name: 'Omar Fake')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: link)
  end

  def message!(conversation, content: 'Hello')
    conversation.messages.create!(account: workspace, inbox: inbox, sender: conversation.contact, message_type: :incoming,
                                  content: content)
  end

  def dispatch!(conversation)
    Omni::InboundDispatchJob.perform_now(workspace.id, conversation.id)
  end

  def stub_flows(status: 'not_handled')
    stub_request(:post, "#{flows_url}/internal/v1/dispatch")
      .to_return(status: 200, headers: { 'Content-Type' => 'application/json' },
                 body: { status: status, run_id: status == 'handled' ? 41 : nil }.compact.to_json)
  end

  def stub_agent(found:)
    body = found ? { agent_id: 5, agent_name: 'Sales', routing_percentage: 100, is_active: true } : {}
    stub_request(:get, "#{ai_url}/v1/runtime/inboxes/#{inbox.id}/agent")
      .to_return(status: found ? 200 : 404, headers: { 'Content-Type' => 'application/json' }, body: body.to_json)
  end

  def person
    user = User.create!(email: "flows.#{SecureRandom.hex(3)}@demo.local", name: 'Flow Agent',
                        password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    user
  end

  def decisions(conversation)
    Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'automation_dispatch')
                           .order(:id).map { |e| e.metadata['decision'] }
  end

  def queued?(conversation)
    Omni::QueueEntry.where(conversation_id: conversation.id).active.exists?
  end

  context 'without an active flow' do
    it 'never calls omni-flows and routes on create as before' do
      stub_agent(found: false)
      conversation = create_conversation

      expect { message!(conversation) }.not_to have_enqueued_job(Omni::InboundDispatchJob)
      expect(queued?(conversation)).to be(true)
      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch")).not_to have_been_made
    end
  end

  context 'with an active flow' do
    before { activate_flows! }

    it 'leaves a new conversation unrouted and queues one dispatch per message' do
      conversation = create_conversation

      expect(queued?(conversation)).to be(false)
      expect { message!(conversation) }.to have_enqueued_job(Omni::InboundDispatchJob).with(workspace.id, conversation.id)
    end

    it 'gives the message to a person when one holds the conversation' do
      conversation = create_conversation
      conversation.update_columns(assignee_id: person.id)
      message!(conversation)
      dispatch!(conversation)

      expect(decisions(conversation)).to eq(['human'])
      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch")).not_to have_been_made
    end

    it 'stops at a flow that handles the message' do
      stub_flows(status: 'handled')
      conversation = create_conversation
      message = message!(conversation)

      expect { dispatch!(conversation) }.not_to have_enqueued_job(Omni::AiReplyJob)
      expect(decisions(conversation)).to eq(['flow'])
      expect(queued?(conversation)).to be(false)
      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch").with do |request|
        sent = JSON.parse(request.body)
        sent['message_id'] == message.id && sent['channel'] == 'web_chat' && sent['may_start'] == true &&
          sent['account_id'] == workspace.id && sent['inbox_channel_id'] == web_channel.id
      end).to have_been_made.once
    end

    it 'goes to the AI Agent when no flow handles it, and then may not start a flow' do
      stub_flows
      stub_agent(found: true)
      conversation = create_conversation
      message!(conversation)

      expect { dispatch!(conversation) }.to have_enqueued_job(Omni::AiReplyJob).with(workspace.id, conversation.id)
      message!(conversation, content: 'Again')
      dispatch!(conversation)

      expect(decisions(conversation)).to eq(%w[ai_agent ai_agent])
      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch").with { |r| JSON.parse(r.body)['may_start'] == false })
        .to have_been_made.once
    end

    it 'routes to a workgroup when there is neither a flow nor an AI Agent' do
      stub_flows
      stub_agent(found: false)
      conversation = create_conversation
      message!(conversation)
      dispatch!(conversation)

      expect(decisions(conversation)).to eq(['workgroup'])
      expect(queued?(conversation)).to be(true)
    end

    it 'decides a message only once' do
      stub_flows(status: 'handled')
      conversation = create_conversation
      message = message!(conversation)
      dispatch!(conversation)
      described_class.enqueue(message)
      dispatch!(conversation)

      expect(decisions(conversation)).to eq(['flow'])
    end

    it 'goes on without omni-flows when it is down' do
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_raise(Errno::ECONNREFUSED)
      stub_agent(found: false)
      conversation = create_conversation
      message!(conversation)
      dispatch!(conversation)

      event = Omni::ConversationEvent.find_by!(conversation_id: conversation.id, event_type: 'automation_dispatch')
      expect(event.metadata).to include('decision' => 'workgroup', 'flows' => 'unavailable')
      expect(queued?(conversation)).to be(true)
    end

    it 'goes on to the AI Agent when omni-flows is slow' do
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_timeout
      stub_agent(found: true)
      conversation = create_conversation
      message!(conversation)

      expect { dispatch!(conversation) }.to have_enqueued_job(Omni::AiReplyJob)
      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch")).to have_been_made.once
      expect(Omni::ConversationOwner.flow_may_speak?(conversation)).to be(false)
    end

    it 'does nothing more when a person takes over while omni-flows is working' do
      conversation = create_conversation
      agent_id = person.id
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_return do
        conversation.update_columns(assignee_id: agent_id)
        { status: 200, body: { status: 'not_handled' }.to_json }
      end
      message!(conversation)

      expect { dispatch!(conversation) }.not_to have_enqueued_job(Omni::AiReplyJob)
      expect(decisions(conversation)).to eq(['human'])
      expect(queued?(conversation)).to be(false)
    end

    it 'lets a resumed run write while its message is still being decided, not after a timeout' do
      conversation = create_conversation
      Omni::ConversationOwner.record!(conversation, message!(conversation), 'ai_agent', 'flows' => 'unavailable')
      seen = []
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_return do
        seen << Omni::ConversationOwner.flow_may_speak?(conversation)
        { status: 200, body: { status: 'handled', run_id: 41 }.to_json }
      end
      Omni::InboundDispatcher.dispatch(message!(conversation, content: 'Back'))
      expect(seen).to eq([true])

      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_timeout
      stub_agent(found: true)
      Omni::InboundDispatcher.dispatch(message!(conversation, content: 'Slow'))
      expect(Omni::ConversationOwner.flow_may_speak?(conversation)).to be(false)
    end

    it 'lets a flow start again after an automatic resolve' do
      stub_flows
      stub_agent(found: true)
      conversation = create_conversation
      message!(conversation)
      dispatch!(conversation)
      conversation.update_columns(last_activity_at: 42.days.ago, waiting_since: nil)
      workspace.update!(auto_resolve_after: 14_400)
      Conversations::ResolutionJob.perform_now(account: workspace)
      expect(conversation.reload).to be_resolved

      conversation.open!
      message!(conversation, content: 'Me again')
      dispatch!(conversation)
      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch").with { |r| JSON.parse(r.body)['may_start'] == true })
        .to have_been_made.twice
    end

    it 'queues a finished voice transcript' do
      conversation = create_conversation
      message = message!(conversation)

      expect { described_class.request!(message, after_transcript: true) }
        .to have_enqueued_job(Omni::InboundDispatchJob).with(workspace.id, conversation.id)
    end

    it "gives back the payload of a button the customer's text names" do
      stub_flows(status: 'handled')
      conversation = create_conversation
      conversation.messages.create!(account: workspace, inbox: inbox, sender: Omni::FlowWorkspace.bot_for!(workspace),
                                    message_type: :outgoing, content: '1. Yes',
                                    content_attributes: { 'omni_flow_buttons' => [{ 'title' => 'Yes', 'payload' => 'p-yes' }] })
      message!(conversation, content: 'yes')
      dispatch!(conversation)

      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch")
        .with { |r| JSON.parse(r.body).dig('message', 'payload') == 'p-yes' }).to have_been_made.once
    end

    it 'stops retrying a failing message and goes on to the next one' do
      stub_flows(status: 'handled')
      stub_agent(found: false)
      conversation = create_conversation
      first = message!(conversation)
      second = message!(conversation, content: 'Second')
      allow(described_class).to receive(:dispatch).and_wrap_original do |original, message|
        raise ActiveRecord::StatementInvalid, 'boom' if message.id == first.id

        original.call(message)
      end

      expect { dispatch!(conversation) }.to have_enqueued_job(Omni::InboundDispatchJob)
      expect(decisions(conversation)).to be_empty
      travel_to(31.seconds.from_now) { dispatch!(conversation) }

      events = Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'automation_dispatch').order(:id)
      expect(events.map { |e| e.metadata['message_id'] }).to eq([first.id, second.id])
      expect(events.first.metadata).to include('decision' => 'workgroup', 'error' => 'dispatch_failed')
    end

    it 'writes one resolved event for a resolve from anywhere, and hands the next session back' do
      stub_agent(found: false) # a reopen by hand asks whether the AI Agent claims it, as before
      conversation = create_conversation
      Omni::ConversationOwner.record!(conversation, message!(conversation), 'ai_agent')
      conversation.toggle_status # what the widget, the public API and auto-resolve do

      events = Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'resolved')
      expect(events.count).to eq(1)
      conversation.open!
      expect(Omni::ConversationOwner.ai?(conversation)).to be(false)
    end

    it 'still answers a conversation a flow handled after flows are turned off' do
      stub_flows(status: 'handled')
      stub_agent(found: false)
      conversation = create_conversation
      message!(conversation)
      dispatch!(conversation)
      Omni::FlowWorkspace.for_account!(workspace.id).update!(active: false)

      expect { message!(conversation, content: 'Still there?') }.to have_enqueued_job(Omni::InboundDispatchJob)
      dispatch!(conversation)
      expect(decisions(conversation)).to eq(%w[flow workgroup])
      expect(a_request(:post, "#{flows_url}/internal/v1/dispatch")).to have_been_made.once
    end

    it 'records a flow that wrote although its dispatch answer never came' do
      stub_agent(found: true)
      conversation = create_conversation
      bot = Omni::FlowWorkspace.bot_for!(workspace)
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_return do
        conversation.messages.create!(account: workspace, inbox: inbox, sender: bot, message_type: :outgoing, content: 'Menu')
        { status: 503 }
      end
      message!(conversation)

      expect { dispatch!(conversation) }.not_to have_enqueued_job(Omni::AiReplyJob)
      expect(decisions(conversation)).to eq(['flow'])
    end

    it 'refuses a flow from the moment it gives up on omni-flows' do
      conversation = create_conversation
      seen = []
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_timeout
      stub_request(:get, "#{ai_url}/v1/runtime/inboxes/#{inbox.id}/agent").to_return do
        seen << Omni::ConversationOwner.may_act?(conversation)
        { status: 404, body: '{}' }
      end
      message!(conversation)
      dispatch!(conversation)

      expect(seen).to eq([false])
    end

    it 'routes a reopen by hand at once, and waits when a customer message reopens' do
      stub_agent(found: false) # a reopen by hand asks whether the AI Agent claims it, as before
      conversation = create_conversation
      conversation.resolved!
      conversation.open!
      expect(queued?(conversation)).to be(true)

      conversation.resolved!
      message!(conversation)
      expect(conversation.reload).to be_open
      expect(queued?(conversation)).to be(false)
    end

    it 'keeps waiting messages for a day and runs ahead of AI work' do
      conversation = create_conversation
      message!(conversation)

      expect(Redis::Alfred.ttl(described_class.queue_key(conversation.id))).to be > 80_000
      expect(Omni::InboundDispatchJob.new.queue_name).to eq('high')
    end

    it 'finds the flow bot without locking once it exists' do
      bot = Omni::FlowWorkspace.bot_for!(workspace)
      expect_any_instance_of(Omni::FlowWorkspace).not_to receive(:with_lock)

      expect(Omni::FlowWorkspace.bot_for!(workspace)).to eq(bot)
    end

    # omni-flows releases a run that failed fast, before it has answered the dispatch.
    def release_during_dispatch(conversation, message_ids)
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_return do
        Omni::FlowRequest.create!(account_id: workspace.id, kind: 'released_run', key: '41')
        message_ids.call.each do |id|
          Omni::DispatchFallback.release(conversation, run_id: '41', message_id: id, reason: 'run_failed')
        end
        { status: 200, body: { status: 'handled', run_id: 41 }.to_json }
      end
    end

    it 'does not record a flow over the release of its run' do
      stub_agent(found: false)
      conversation = create_conversation
      message = nil
      release_during_dispatch(conversation, -> { [message.id] })
      message = message!(conversation)
      dispatch!(conversation)

      expect(decisions(conversation)).to eq(['workgroup'])
      expect(Omni::ConversationOwner.last_decision(conversation).metadata).to include('released_run_id' => '41')
    end

    it 'releases without a message id while the message is still being decided' do
      stub_agent(found: false)
      conversation = create_conversation
      Omni::ConversationOwner.record!(conversation, message!(conversation), 'ai_agent')
      release_during_dispatch(conversation, -> { [nil] })
      Omni::InboundDispatcher.dispatch(message!(conversation, content: 'Next'))

      expect(decisions(conversation)).to eq(%w[ai_agent workgroup])
    end

    it 'hands a message on once when its run is released twice' do
      stub_agent(found: true)
      conversation = create_conversation
      message = nil
      release_during_dispatch(conversation, -> { [nil, message.id] })
      message = message!(conversation)

      expect { dispatch!(conversation) }.to have_enqueued_job(Omni::AiReplyJob).once
      expect(decisions(conversation)).to eq(['ai_agent'])
    end

    it 'takes two messages one at a time, in the order they arrived' do
      sent = []
      stub_request(:post, "#{flows_url}/internal/v1/dispatch").to_return do |request|
        sent << JSON.parse(request.body)['message_id']
        { status: 200, body: { status: 'handled', run_id: 41 }.to_json }
      end
      conversation = create_conversation
      first = message!(conversation)
      second = message!(conversation, content: 'Second')
      lock = Omni::AiRunLock.new(conversation.id, namespace: 'dispatch')
      lock.acquire

      expect { dispatch!(conversation) }.to have_enqueued_job(Omni::InboundDispatchJob)
      expect(sent).to be_empty
      lock.release
      dispatch!(conversation)
      expect(sent).to eq([first.id, second.id])
    end
  end
end
