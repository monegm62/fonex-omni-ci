# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Phase 7 S6: an incoming customer message on an inbox with an AI Agent, while
# no human holds the conversation, enqueues Omni::AiReplyJob; routing waits for
# the AI's handover instead of queueing the conversation for humans first.
RSpec.describe Omni::MessageAiHookConcern do
  let!(:workspace) { Account.create!(name: 'Acme AI Hook') }
  let(:ai_url) { 'http://omni-ai.test' }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Hook Webchat', tag: 'ai_hook_web' })
  end
  let(:inbox) { web_channel.inbox }
  let!(:support) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Support', priority: 3, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: 'ai-hook-spec-secret', OMNI_AI_ENABLED: 'true', OMNI_AI_URL: ai_url) { example.run }
  end

  def create_conversation(assignee: nil)
    contact = Contact.create!(account: workspace, name: 'Omar Fake')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci, assignee: assignee)
  end

  def message!(conversation, type: :incoming, private: false)
    sender = type == :incoming ? conversation.contact : nil
    conversation.messages.create!(account: workspace, inbox: inbox, sender: sender, message_type: type, private: private,
                                  content: 'Hello')
  end

  def stub_agent(status: 200, percentage: 100)
    body = status == 200 ? { agent_id: 5, agent_name: 'Sales', routing_percentage: percentage, is_active: true }.to_json : '{}'
    stub_request(:get, "#{ai_url}/v1/runtime/inboxes/#{inbox.id}/agent")
      .to_return(status: status, headers: { 'Content-Type' => 'application/json' }, body: body)
  end

  def create_agent_user
    user = User.create!(email: "hook.#{SecureRandom.hex(3)}@demo.local", name: 'Hook Agent',
                        password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    user
  end

  describe 'incoming message' do
    it 'enqueues one AI run for an incoming customer message on an unheld conversation' do
      conversation = create_conversation
      expect { message!(conversation) }.to have_enqueued_job(Omni::AiReplyJob).with(workspace.id, conversation.id)
      expect(Omni::AiRunLock.new(conversation.id).pending?).to be(true)
    end

    it 'skips the job when omni-ai already said the inbox has no agent, unless the AI holds the conversation' do
      stub_agent(status: 404)
      Omni::AiServiceClient.new.inbox_agent(account_id: workspace.id, inbox_id: inbox.id)

      unclaimed = create_conversation
      expect { message!(unclaimed) }.not_to have_enqueued_job(Omni::AiReplyJob)

      # Claimed earlier by our AI Agent: the job must still run, to hand it to humans.
      claimed = create_conversation
      bot = Omni::AiAgentBot.bot_for!(account: workspace, ai_agent_id: 5, name: 'AI Agent: Sales')
      claimed.update!(ai_assignee: bot)
      expect { message!(claimed) }.to have_enqueued_job(Omni::AiReplyJob).with(workspace.id, claimed.id)
    end

    it 'ignores outgoing and private messages' do
      conversation = create_conversation
      expect { message!(conversation, type: :outgoing) }.not_to have_enqueued_job(Omni::AiReplyJob)
      expect { message!(conversation, type: :outgoing, private: true) }.not_to have_enqueued_job(Omni::AiReplyJob)
    end

    it 'never triggers while the flag is off' do
      conversation = create_conversation
      with_modified_env(OMNI_AI_ENABLED: 'false') do
        expect { message!(conversation) }.not_to have_enqueued_job(Omni::AiReplyJob)
      end
      expect(Omni::AiRunLock.new(conversation.id).pending?).to be(false)
    end

    it 'never triggers on a conversation a human holds: assigned, queued, or handed over by the AI' do
      assigned = create_conversation(assignee: create_agent_user)
      expect { message!(assigned) }.not_to have_enqueued_job(Omni::AiReplyJob)

      queued = create_conversation
      Omni::RoutingEngine.new(account: workspace).route_conversation!(queued, workgroup: support)
      expect { message!(queued) }.not_to have_enqueued_job(Omni::AiReplyJob)

      handed_over = create_conversation
      Omni::ConversationEvent.record!(account: workspace, conversation: handed_over, event_type: 'bot_handover', summary: 'AI handed over')
      expect { message!(handed_over) }.not_to have_enqueued_job(Omni::AiReplyJob)

      # Resolved by a person since the handover: the AI may answer the next visit again.
      Omni::ConversationEvent.record!(account: workspace, conversation: handed_over, event_type: 'resolved', summary: 'Resolved',
                                      occurred_at: 1.minute.from_now)
      expect { message!(handed_over) }.to have_enqueued_job(Omni::AiReplyJob)
    end
  end

  describe 'routing on create' do
    before do
      Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: support, name: 'All to Support', enabled: true)
    end

    it 'leaves a new conversation to the AI Agent when the inbox has one' do
      stub_agent
      conversation = create_conversation
      expect(Omni::QueueEntry.where(conversation_id: conversation.id)).to be_empty
    end

    it 'routes to humans as before when the inbox has no agent, the percentage skips it, or the flag is off' do
      stub_agent(status: 404)
      expect(Omni::QueueEntry.where(conversation_id: create_conversation.id).count).to eq(1)

      with_modified_env(OMNI_AI_ENABLED: 'false') do
        expect(Omni::QueueEntry.where(conversation_id: create_conversation.id).count).to eq(1)
      end
    end

    it 'routes to humans a conversation the routing percentage leaves out' do
      stub_agent(percentage: 0)
      expect(Omni::QueueEntry.where(conversation_id: create_conversation.id).count).to eq(1)
    end

    it 'routes to humans when omni-ai is down' do
      stub_request(:get, "#{ai_url}/v1/runtime/inboxes/#{inbox.id}/agent").to_timeout
      expect(Omni::QueueEntry.where(conversation_id: create_conversation.id).count).to eq(1)
    end
  end

  describe Omni::AiChannelRuntime do
    it 'picks a conversation by routing percentage, the same way every time' do
      expect(described_class.picks?(12_345, 100)).to be(true)
      expect(described_class.picks?(12_345, 0)).to be(false)
      expect(Array.new(3) { described_class.picks?(777, 50) }.uniq.size).to eq(1)
      picked = (1..1000).count { |id| described_class.picks?(id, 30) }
      expect(picked).to be_between(200, 400)
    end
  end

  describe Omni::AiRunLock do
    it 'lets one holder run at a time and only the holder release' do
      first = described_class.new(424_242)
      second = described_class.new(424_242)
      expect(first.acquire).to be(true)
      expect(second.acquire).to be(false)
      second.release
      expect(second.acquire).to be(false)
      first.release
      expect(second.acquire).to be(true)
      second.release
    end

    it 'renews its own lock before each run and cannot renew or release a lock that expired and moved on' do
      first = described_class.new(535_353)
      expect(first.acquire).to be(true)
      Redis::Alfred.expire(first.lock_key, 5)
      expect(first.renew!).to be(true)
      expect(Redis::Alfred.ttl(first.lock_key)).to be > 100

      # The lock expired (worker stalled); another job takes it over.
      Redis::Alfred.delete(first.lock_key)
      second = described_class.new(535_353)
      expect(second.acquire).to be(true)
      expect(first.renew!).to be(false)
      first.release
      expect(described_class.new(535_353).acquire).to be(false)
      second.release
    end

    it 'clears only the pending mark it took, not one set by a newer message' do
      lock = described_class.new(636_363)
      lock.mark_pending!
      taken = lock.pending_token
      lock.mark_pending!
      lock.clear_pending!(taken)
      expect(lock.pending?).to be(true)
      lock.clear_pending!(lock.pending_token)
      expect(lock.pending?).to be(false)
    end
  end
end
