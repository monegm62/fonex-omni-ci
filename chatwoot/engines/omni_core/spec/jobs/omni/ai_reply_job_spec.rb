# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Phase 7 S6: the reply job asks omni-ai for the AI Agent's turn and applies it.
RSpec.describe Omni::AiReplyJob do
  let!(:workspace) { Account.create!(name: 'Acme AI Job') }
  let(:secret) { 'ai-job-spec-secret' }
  let(:ai_url) { 'http://omni-ai.test' }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Job Webchat', tag: 'ai_job_web' })
  end
  let(:inbox) { web_channel.inbox }
  let!(:billing) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Billing', priority: 2, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
  end
  let(:agent_url) { "#{ai_url}/v1/runtime/inboxes/#{inbox.id}/agent" }
  let(:reply_url) { "#{ai_url}/v1/runtime/conversations/#{conversation.id}/reply" }
  let(:conversation) do
    contact = Contact.create!(account: workspace, name: 'Hana Fake')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_AI_ENABLED: 'true', OMNI_AI_URL: ai_url) { example.run }
  end

  def stub_agent(percentage: 100, active: true)
    stub_request(:get, agent_url).to_return(
      status: 200, headers: { 'Content-Type' => 'application/json' },
      body: { agent_id: 5, agent_name: 'Sales', routing_percentage: percentage, is_active: active }.to_json
    )
  end

  def json_response(body)
    { status: 200, headers: { 'Content-Type' => 'application/json' }, body: body.to_json }
  end

  def customer_says(text)
    conversation.messages.create!(account: workspace, inbox: inbox, sender: conversation.contact, message_type: :incoming, content: text)
  end

  def bot_replies
    conversation.messages.where(message_type: :outgoing, private: false, sender_type: 'AgentBot')
  end

  def create_agent_user(email)
    user = User.create!(email: email, name: 'Job Agent', password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    user
  end

  it 'posts the reply as the AI Agent, claims the conversation, and sends a signed request with the history' do
    stub_agent
    stub_request(:post, reply_url).to_return(json_response(status: 'reply', run_id: 'run-1', reply: { content: 'Hello, how can I help?' }))
    customer_says('Hi, is the blue shirt in stock?')

    described_class.perform_now(workspace.id, conversation.id)

    reply = bot_replies.last
    expect(reply.content).to eq('Hello, how can I help?')
    expect(reply.sender.name).to eq('AI Agent: Sales')
    expect(reply.content_attributes['ai_run_id']).to eq('run-1')
    expect(conversation.reload.assignee_agent_bot_id).to eq(reply.sender_id)
    expect(conversation.assignee_id).to be_nil

    expect(a_request(:post, reply_url).with do |req|
      claims = Omni::ServiceToken.verify(req.headers['Authorization'].delete_prefix('Bearer '), issuer: 'omni-core',
                                                                                                audience: 'omni-ai', secret: secret)
      body = JSON.parse(req.body)
      claims['account_id'] == workspace.id && body['agent_id'] == 5 && body['inbox_id'] == inbox.id &&
        body.dig('channel', 'supports_cards') == false &&
        body['messages'].map { |m| [m['role'], m['content']] } == [['customer', 'Hi, is the blue shirt in stock?']]
    end).to have_been_made.once
  end

  def late_voice_note
    message = conversation.messages.new(account: workspace, inbox: inbox, message_type: :incoming, sender: conversation.contact)
    message.attachments.new(account_id: workspace.id, file_type: :audio,
                            file: { io: StringIO.new('OggS-fake'), filename: 'voice.ogg', content_type: 'audio/ogg' })
    message.save!
    message
  end

  it 'gives a voice note that arrived during a run to the next run, after that reply' do
    stub_agent
    stub_request(:post, reply_url).to_return do
      late_voice_note if conversation.messages.where(message_type: :incoming).count == 1
      json_response(status: 'reply', run_id: 'run-9', reply: { content: 'Sure.' })
    end
    customer_says('Hello')

    described_class.perform_now(workspace.id, conversation.id)

    expect(a_request(:post, reply_url).with do |req|
      JSON.parse(req.body)['messages'].map { |m| m['role'] } == %w[customer assistant customer]
    end).to have_been_made.once
  end

  it 'hands over to the workgroup omni-ai names' do
    stub_agent
    stub_request(:post, reply_url).to_return(json_response(status: 'handover', run_id: 'run-2',
                                                           handover: { workgroup: 'Billing', reason: 'Refund request' }))
    customer_says('I want my money back')

    described_class.perform_now(workspace.id, conversation.id)

    expect(Omni::QueueEntry.find_by!(conversation_id: conversation.id).workgroup_id).to eq(billing.id)
    expect(conversation.reload.assignee_agent_bot_id).to be_nil
    expect(bot_replies).to be_empty
    expect(Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'bot_handover').count).to eq(1)
  end

  it 'posts the reply that promised a person, then hands over (Meta policy)' do
    stub_agent
    stub_request(:post, reply_url).to_return(json_response(status: 'handover', run_id: 'run-7',
                                                           reply: { content: 'A colleague will take over.' },
                                                           handover: { workgroup: nil, reason: 'The AI Agent could not answer' }))
    customer_says('I still need help')

    described_class.perform_now(workspace.id, conversation.id)

    expect(bot_replies.pluck(:content)).to eq(['A colleague will take over.'])
    expect(Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'bot_handover').count).to eq(1)
  end

  it 'posts the handover summary omni-ai sends as a private note before routing (Phase 7 S7)' do
    stub_agent
    summary = { intent: 'I want my money back', ids: ['100000103'], tried: ['find_order'], language: 'en' }
    stub_request(:post, reply_url).to_return(json_response(status: 'handover', run_id: 'run-5',
                                                           handover: { workgroup: 'Billing', reason: 'Refund request',
                                                                       summary: summary }))
    customer_says('I want my money back')

    described_class.perform_now(workspace.id, conversation.id)

    note = conversation.messages.where(private: true).order(:id).last
    expect(note.content).to eq("Conversation Summary\nIntent: I want my money back\nLanguage: en\n" \
                               "Order numbers: 100000103\nTried by AI: find_order")
    expect(note.content_attributes['omni_kind']).to eq('handover_summary')
    expect(Omni::QueueEntry.find_by!(conversation_id: conversation.id).workgroup_id).to eq(billing.id)
  end

  it 'leaves a private note and no reply while a tool call waits for approval' do
    stub_agent
    stub_request(:post, reply_url).to_return(json_response(status: 'awaiting_approval', run_id: 'run-3',
                                                           approval: { id: 9, tool_name: 'create_refund' }))
    customer_says('Refund please')

    described_class.perform_now(workspace.id, conversation.id)

    expect(bot_replies).to be_empty
    note = conversation.messages.where(private: true).last
    expect(note.content).to eq('AI Agent: Sales is waiting for approval to run create_refund.')
    expect(note.content_attributes['omni_awaiting_approval']).to be(true)
  end

  it 'hands over by itself when nobody decides a held tool call in time' do
    stub_agent
    stub_request(:post, reply_url)
      .to_return(json_response(status: 'awaiting_approval', approval: { id: 9, tool_name: 'create_refund', expires_in: 120 }))
      .then.to_return(json_response(status: 'handover', handover: { workgroup: nil, reason: 'Nobody decided in time' }))
    conversation.update!(team_id: billing.chatwoot_team_id)
    customer_says('Refund please')

    freeze_time do
      expect { described_class.perform_now(workspace.id, conversation.id) }
        .to have_enqueued_job(Omni::AiApprovalTimeoutJob).with(workspace.id, conversation.id).at(125.seconds.from_now)
    end
    Omni::AiApprovalTimeoutJob.perform_now(workspace.id, conversation.id)

    expect(Omni::QueueEntry.find_by!(conversation_id: conversation.id).workgroup_id).to eq(billing.id)
  end

  it 'hands over to humans when omni-ai fails, and the AI stays out afterwards' do
    stub_agent
    stub_request(:post, reply_url).to_return(status: 500, body: 'boom')
    conversation.update!(team_id: billing.chatwoot_team_id)
    customer_says('Hello?')

    described_class.perform_now(workspace.id, conversation.id)

    expect(Omni::QueueEntry.find_by!(conversation_id: conversation.id).workgroup_id).to eq(billing.id)
    note = conversation.messages.where(private: true).last
    expect(note.content).to eq(Omni::AiReplyRunner::FAILURE_REASON)

    customer_says('Anyone there?')
    described_class.perform_now(workspace.id, conversation.id)
    expect(a_request(:post, reply_url)).to have_been_made.once
  end

  it 'drops the reply when a person took the conversation during the run' do
    stub_agent
    agent = create_agent_user('job.joiner@demo.local')
    stub_request(:post, reply_url).to_return do
      conversation.reload.update!(assignee: agent)
      json_response(status: 'reply', reply: { content: 'Too late' })
    end
    customer_says('Hi')

    described_class.perform_now(workspace.id, conversation.id)

    expect(conversation.messages.where(sender_type: 'AgentBot')).to be_empty
    expect(Omni::QueueEntry.where(conversation_id: conversation.id)).to be_empty
    expect(Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'bot_handover')).to be_empty
    expect(conversation.reload.assignee_id).to eq(agent.id)
  end

  it 'hands over when applying the reply raises, without leaking the error text to the log' do
    stub_agent
    stub_request(:post, reply_url).to_return(json_response(status: 'reply', reply: { content: 'Hello' }))
    allow_any_instance_of(Omni::AiMessagePoster).to receive(:reply!).and_raise(RuntimeError, 'secret customer text')
    allow(Rails.logger).to receive(:error)
    conversation.update!(team_id: billing.chatwoot_team_id)
    customer_says('Hi')

    described_class.perform_now(workspace.id, conversation.id)

    expect(Omni::QueueEntry.find_by!(conversation_id: conversation.id).workgroup_id).to eq(billing.id)
    expect(conversation.messages.where(private: true).last.content).to eq(Omni::AiReplyRunner::FAILURE_REASON)
    expect(Rails.logger).to have_received(:error).with(/RuntimeError/)
    expect(Rails.logger).not_to have_received(:error).with(/secret customer text/)
    expect(Omni::AiRunLock.new(conversation.id).pending?).to be(false)
  end

  it 'keeps the conversation pending and re-raises when the handover after a failure also fails' do
    stub_agent
    stub_request(:post, reply_url).to_return(status: 500, body: 'boom')
    allow_any_instance_of(Omni::AiHandoverService).to receive(:call).and_raise(ActiveRecord::StatementTimeout)
    customer_says('Hi')

    expect { described_class.perform_now(workspace.id, conversation.id) }.to raise_error(ActiveRecord::StatementTimeout)
    expect(Omni::AiRunLock.new(conversation.id).pending?).to be(true)
    expect(Omni::AiRunLock.new(conversation.id).acquire).to be(true)
  end

  it 'runs on the omni_ai queue' do
    expect(described_class.new.queue_name).to eq('omni_ai')
  end

  it 'does nothing when the routing percentage leaves the conversation to humans or the flag is off' do
    stub_agent(percentage: 0)
    customer_says('Hi')
    described_class.perform_now(workspace.id, conversation.id)
    expect(a_request(:post, reply_url)).not_to have_been_made

    with_modified_env(OMNI_AI_ENABLED: 'false') do
      Omni::AiRunLock.new(conversation.id).mark_pending!
      described_class.perform_now(workspace.id, conversation.id)
    end
    expect(a_request(:get, agent_url)).to have_been_made.once
  end

  describe 'one run per conversation' do
    it 'does not run while another run holds the lock, and the holder picks the message up afterwards' do
      stub_agent
      stub_request(:post, reply_url).to_return(json_response(status: 'reply', reply: { content: 'Answer' }))
      customer_says('First question')

      other_run = Omni::AiRunLock.new(conversation.id)
      expect(other_run.acquire).to be(true)
      # Re-checks later in case the holder died; once per wait window, not once per job.
      expect { described_class.perform_now(workspace.id, conversation.id) }
        .to have_enqueued_job(described_class).with(workspace.id, conversation.id).exactly(:once)
      expect { described_class.perform_now(workspace.id, conversation.id) }.not_to have_enqueued_job(described_class)
      expect(a_request(:post, reply_url)).not_to have_been_made
      expect(Omni::AiRunLock.new(conversation.id).pending?).to be(true)

      other_run.release
      described_class.perform_now(workspace.id, conversation.id)
      expect(a_request(:post, reply_url)).to have_been_made.once
      expect(Omni::AiRunLock.new(conversation.id).pending?).to be(false)
    end

    it 'runs once more for a message that arrives during the run' do
      stub_agent
      calls = 0
      stub_request(:post, reply_url).to_return do
        calls += 1
        Omni::AiRunLock.new(conversation.id).mark_pending! if calls == 1
        json_response(status: 'reply', reply: { content: "Answer #{calls}" })
      end
      customer_says('First question')

      described_class.perform_now(workspace.id, conversation.id)

      expect(calls).to eq(2)
      expect(bot_replies.order(:id).pluck(:content)).to eq(['Answer 1', 'Answer 2'])
    end

    it 'is not re-enqueued when nothing is pending' do
      Omni::AiRunLock.new(conversation.id).acquire
      expect { described_class.perform_now(workspace.id, conversation.id) }.not_to have_enqueued_job(described_class)
    end

    it 'leaves the message pending when the worker dies mid-run, so the next job answers it' do
      stub_agent
      stub_request(:post, reply_url).to_return(json_response(status: 'reply', reply: { content: 'Answer' }))
      customer_says('Question')
      allow(Omni::AiReplyRunner).to receive(:new).and_raise(SignalException, 'TERM')

      expect { described_class.perform_now(workspace.id, conversation.id) }.to raise_error(SignalException)
      expect(Omni::AiRunLock.new(conversation.id).pending?).to be(true)

      allow(Omni::AiReplyRunner).to receive(:new).and_call_original
      described_class.perform_now(workspace.id, conversation.id)
      expect(bot_replies.pluck(:content)).to eq(['Answer'])
    end
  end
end
