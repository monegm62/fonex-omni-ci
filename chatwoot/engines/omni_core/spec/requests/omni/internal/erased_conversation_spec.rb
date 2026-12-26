# frozen_string_literal: true

require_relative '../../../omni_privacy_helper'

# omni-ai and omni-flows may still work on a conversation while its customer is erased, or ask for it later.
RSpec.describe 'Omni internal API — an erased conversation', type: :request do
  include_context 'with privacy requests'

  let(:contact) { new_contact }
  let(:conversation) { conversation_for(contact) }
  let(:voice) { say(conversation, nil) }

  before do
    Omni::ChannelConfig.create!(account: workspace, inbox: whatsapp.inbox, channel_kind: 'whatsapp_cloud', tag: 'wa_erased')
    voice
    member!('sara@demo.local', 'admin', name: 'Sara')
    conversation.update!(assignee: admin)
  end

  def call(verb, path, body = {}, issuer: 'omni-ai')
    secret = issuer == 'omni-ai' ? 'privacy-spec-secret' : 'privacy-spec-flows'
    token = Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: workspace.id, secret: secret)
    options = verb == :get ? { params: body } : { params: body, as: :json }
    public_send(verb, "/api/omni/internal/v1/#{path}", headers: { 'Authorization' => "Bearer #{token}" }, **options)
    response.status
  end

  def ai_calls
    agent = { conversation_id: conversation.id, agent_id: 7, agent_name: 'Sales', run_id: 'r1' }
    {
      ticket: [:post, 'ai_tools/create_ticket', { **agent, arguments: { subject: 'Mona wants a refund' } }],
      handover: [:post, 'ai_tools/handover', { **agent, arguments: { reason: 'Mona is angry' }, summary: { request: 'Mona' } }],
      label: [:post, 'ai_tools/add_label', { **agent, arguments: { label: 'vip' } }],
      reply: [:post, 'ai_messages', { **agent, content: 'Dear Mona' }],
      note: [:post, 'ai_notes', { **agent, content: 'Mona waits' }],
      sentiment: [:get, "sentiment/conversations/#{conversation.id}"],
      sentiment_result: [:put, "sentiment/conversations/#{conversation.id}", { last_customer_message_id: voice.id, sentiment: 'negative' }],
      insight: [:put, "conversation_insights/#{conversation.id}", { classification: 'inquiry_only', evidence: 'Mona said' }],
      assist: [:get, "assist/conversations/#{conversation.id}", { user_id: admin.id }],
      writing: [:get, "writing/conversations/#{conversation.id}", { user_id: admin.id }]
    }
  end

  def flow_calls
    base = { account_id: workspace.id, conversation_id: conversation.id, run_id: 'f1' }
    {
      ticket: [:post, 'flows/actions/create_ticket', { **base, action_id: 'a1', args: { subject: 'Mona wants a refund' } }],
      messages: [:post, 'flows/messages', { **base, batch_id: 'b1', items: [{ type: 'text', text: 'Dear Mona' }] }],
      load: [:post, 'flows/conversations', base],
      start: [:post, 'flows/conversations', { account_id: workspace.id, contact_id: contact.id, inbox_id: whatsapp.inbox.id }]
    }
  end

  def answers(calls, issuer)
    calls.transform_values { |verb, path, body| call(verb, path, body || {}, issuer: issuer) }
  end

  it 'is answered as one that does not exist, and nothing is written about the person' do
    expect(call(:get, "sentiment/conversations/#{conversation.id}")).to eq(200)
    expect(call(:post, 'flows/conversations', flow_calls[:load].last, issuer: 'omni-flows')).to eq(200)
    erase!('contact', contact)
    counts = -> { [Conversation.count, Message.count, Omni::Ticket.count, Omni::ConversationEvent.count, Omni::ConversationInsight.count] }
    before = counts.call

    expect(answers(ai_calls, 'omni-ai')).to eq(ai_calls.transform_values { 404 })
    expect(answers(flow_calls, 'omni-flows')).to eq(flow_calls.transform_values { 404 })
    expect(call(:put, "voice_notes/#{voice.id}/transcript", { status: 'done', transcript_text: 'Mona speaks' })).to eq(409)

    expect(counts.call).to eq(before)
    expect(places_with('mona')).to be_empty
  end

  it 'gives the scoring job nothing, also by id' do
    say(conversation, 'the blue shirt')
    erase!('contact', contact, keep_text: true)

    call(:get, 'ai_evaluation/conversations', { ids: conversation.id })

    expect(response.parsed_body['items']).to eq([])
  end

  it 'lets a run be released, so that omni-flows stops asking' do
    erase!('contact', contact)

    status = call(:post, 'flows/release', { account_id: workspace.id, conversation_id: conversation.id, run_id: 'f1', reason: 'failed' },
                  issuer: 'omni-flows')

    expect([status, response.parsed_body['released']]).to eq([200, false])
  end

  it 'starts no new conversation for an erased contact, by whatever way' do
    link = conversation.contact_inbox
    erase!('contact', contact)

    talk = Conversation.new(account: workspace, inbox: whatsapp.inbox, contact: contact.reload, contact_inbox: link)

    expect(talk).not_to be_valid
    expect(talk.errors[:base]).to eq(['The data of this customer was erased'])
  end
end
