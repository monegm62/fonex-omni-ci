# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 7 S6: omni-ai runs the built-in tools on real conversations through
# omni-core, acting as the AI Agent (design §13).
RSpec.describe 'Omni internal API — AI tools', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme AI Tools') }
  let!(:other_workspace) { Account.create!(name: 'Other AI Tools') }
  let(:secret) { 'ai-tools-spec-secret' }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Tools Webchat', tag: 'ai_tools_web' })
  end
  let!(:api_inbox) do
    Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Tools API')
  end
  let!(:billing) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Billing', priority: 2, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
  end
  let!(:support) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Support', priority: 3, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_AI_ENABLED: 'false') { example.run }
  end

  def service_headers(account_id, issuer: 'omni-ai')
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: account_id,
                                                            secret: secret)}" }
  end

  def create_conversation(account: workspace, inbox: web_channel.inbox, contact: nil)
    contact ||= Contact.create!(account: account, name: 'Mona Fake', email: "mona.#{SecureRandom.hex(3)}@example.test")
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: ci)
  end

  def call_tool(key, conversation, arguments = {}, account_id: workspace.id, agent: { agent_id: 7, agent_name: 'Sales' })
    post "/api/omni/internal/v1/ai_tools/#{key}",
         params: { conversation_id: conversation.id, run_id: 'run-42', arguments: arguments }.merge(agent),
         headers: service_headers(account_id), as: :json
  end

  describe 'auth and tenancy' do
    let(:conversation) { create_conversation }

    it 'refuses a missing token and a token not issued by omni-ai' do
      post '/api/omni/internal/v1/ai_tools/add_label', params: { conversation_id: conversation.id }, as: :json
      expect(response).to have_http_status(:unauthorized)

      post '/api/omni/internal/v1/ai_tools/add_label', params: { conversation_id: conversation.id },
                                                       headers: service_headers(workspace.id, issuer: 'omni-core'), as: :json
      expect(response).to have_http_status(:unauthorized)
    end

    it 'returns 404 for a conversation of another workspace and for an unknown key' do
      call_tool('add_label', conversation, { label: 'VIP' }, account_id: other_workspace.id)
      expect(response).to have_http_status(:not_found)

      call_tool('delete_everything', conversation)
      expect(response).to have_http_status(:not_found)
    end

    it 'requires the agent it acts for and a conversation id' do
      call_tool('add_label', conversation, { label: 'VIP' }, agent: {})
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['error']).to eq('invalid_agent')

      post '/api/omni/internal/v1/ai_tools/add_label', params: { agent_id: 7, agent_name: 'Sales' },
                                                       headers: service_headers(workspace.id), as: :json
      expect(response).to have_http_status(:bad_request)
    end
  end

  describe 'handover' do
    it 'queues the conversation for the named workgroup as the AI Agent and records bot_handover' do
      conversation = create_conversation
      call_tool('handover', conversation, { reason: 'Customer asks for a refund', workgroup: 'billing' })

      expect(response).to have_http_status(:ok)
      body = response.parsed_body
      expect(body).to include('ok' => true, 'status' => 'handover', 'routed' => true)
      expect(body['workgroup']).to eq('id' => billing.id, 'name' => 'Billing')

      entry = Omni::QueueEntry.find_by!(conversation_id: conversation.id)
      expect(entry.workgroup_id).to eq(billing.id)
      expect(entry.status).to eq('queued')

      event = Omni::ConversationEvent.find_by!(conversation_id: conversation.id, event_type: 'bot_handover')
      expect(event.actor_user_id).to be_nil
      expect(event.summary).to eq('AI Agent: Sales handed over to Billing')
      expect(event.metadata).to include('actor_type' => 'ai_agent', 'actor_name' => 'AI Agent: Sales', 'ai_agent_id' => 7,
                                        'to_workgroup_id' => billing.id)

      note = conversation.messages.where(private: true).last
      expect(note.content).to eq('Customer asks for a refund')
      expect(note.sender).to be_a(AgentBot)
      expect(note.sender.name).to eq('AI Agent: Sales')

      audit = Omni::AuditLog.where(action: 'ai_tool.handover', account_id: workspace.id).last
      expect(audit.actor_user_id).to be_nil
      expect(audit.metadata).to include('actor_name' => 'AI Agent: Sales', 'run_id' => 'run-42', 'ok' => true)
    end

    # Phase 7 S7 (owner idea 1): omni-ai sends a summary with the handover; the team reads it
    # as a private note posted before the conversation is routed.
    it 'posts the handover summary as a private note before routing, after the reason note' do
      conversation = create_conversation
      summary = { intent: 'Cancel order 100000101', ids: %w[100000101 TRK-DEMO-0104], tried: %w[find_order cancel_order],
                  language: 'ar-Latn-EG' }
      post '/api/omni/internal/v1/ai_tools/handover',
           params: { conversation_id: conversation.id, run_id: 'run-42', agent_id: 7, agent_name: 'Sales',
                     arguments: { reason: 'Paid online, refund needs a person', workgroup: 'billing' }, summary: summary },
           headers: service_headers(workspace.id), as: :json

      expect(response).to have_http_status(:ok)
      notes = conversation.messages.where(private: true).order(:id).to_a
      expect(notes.first.content).to eq('Paid online, refund needs a person')
      note = notes.last
      expect(note.content).to eq("Conversation Summary\nIntent: Cancel order 100000101\nLanguage: ar-Latn-EG\n" \
                                 "Order numbers: 100000101, TRK-DEMO-0104\nTried by AI: find_order, cancel_order")
      expect(note.content_attributes['omni_kind']).to eq('handover_summary')
      expect(note.content_attributes['summary']).to eq('intent' => 'Cancel order 100000101',
                                                       'ids' => %w[100000101 TRK-DEMO-0104],
                                                       'tried' => %w[find_order cancel_order], 'language' => 'ar-Latn-EG')
      expect(note.sender.name).to eq('AI Agent: Sales')
      expect(note.created_at).to be <= Omni::QueueEntry.find_by!(conversation_id: conversation.id).created_at
      expect(request.filtered_parameters['summary']).to eq('[FILTERED]')
    end

    it 'posts no summary note without a summary, and drops values that are not short text' do
      conversation = create_conversation
      call_tool('handover', conversation, { reason: 'x', workgroup: 'billing' })
      expect(conversation.messages.where(private: true).count).to eq(1)

      other = create_conversation
      post '/api/omni/internal/v1/ai_tools/handover',
           params: { conversation_id: other.id, run_id: 'run-43', agent_id: 7, agent_name: 'Sales',
                     arguments: { reason: 'x', workgroup: 'billing' },
                     summary: { intent: 'a' * 500, ids: [{ evil: 1 }, '42'], tried: 'not a list', language: '<b>x</b>' } },
           headers: service_headers(workspace.id), as: :json
      note = other.messages.where(private: true).order(:id).last
      expect(note.content).to eq("Conversation Summary\nIntent: #{'a' * 200}\nOrder numbers: 42")
      expect(note.content_attributes['summary']).to eq('intent' => 'a' * 200, 'ids' => ['42'], 'tried' => [], 'language' => nil)
    end

    it 'starts the wait clock at the handover when the AI had answered, and keeps an older one' do
      answered = create_conversation
      answered.update!(waiting_since: nil)
      freeze_time do
        call_tool('handover', answered, { reason: 'x', workgroup: 'billing' })
        expect(answered.reload.waiting_since).to eq(Time.current)
      end

      waiting = create_conversation
      waiting.update!(waiting_since: 10.minutes.ago.change(usec: 0))
      started = waiting.waiting_since
      call_tool('handover', waiting, { reason: 'x', workgroup: 'billing' })
      expect(waiting.reload.waiting_since).to eq(started)
    end

    it 'keeps tool arguments and contact details out of the request log' do
      call_tool('handover', create_conversation, { reason: 'Customer phone is +15550001234', workgroup: 'billing' })
      expect(request.filtered_parameters['arguments']).to eq('[FILTERED]')
      expect(request.filtered_parameters['conversation_id']).to be_present
    end

    it 'accepts a workgroup id, falls back to the conversation workgroup, and does nothing once a human holds it' do
      by_id = create_conversation
      call_tool('handover', by_id, { reason: 'x', workgroup_id: support.id })
      expect(response.parsed_body.dig('workgroup', 'id')).to eq(support.id)

      fallback = create_conversation
      fallback.update!(team_id: support.chatwoot_team_id)
      call_tool('handover', fallback, { reason: 'Unknown team asked', workgroup: 'No Such Group' })
      expect(response.parsed_body.dig('workgroup', 'name')).to eq('Support')
      expect(Omni::QueueEntry.find_by!(conversation_id: fallback.id).workgroup_id).to eq(support.id)

      call_tool('handover', fallback, { reason: 'again' })
      expect(response.parsed_body).to eq('ok' => true, 'status' => 'already_with_human')
      expect(Omni::ConversationEvent.where(conversation_id: fallback.id, event_type: 'bot_handover').count).to eq(1)
    end

    it 'reuses one AgentBot per agent and renames it with the agent' do
      conversation = create_conversation
      call_tool('add_label', conversation, { label: 'none' })
      call_tool('add_label', conversation, { label: 'none' }, agent: { agent_id: 7, agent_name: 'Sales Desk' })

      rows = Omni::AiAgentBot.where(account_id: workspace.id, ai_agent_id: 7)
      expect(rows.count).to eq(1)
      expect(rows.first.agent_bot.name).to eq('AI Agent: Sales Desk')
      expect(AgentBot.where(account_id: workspace.id).count).to eq(1)
    end
  end

  describe 'add_label' do
    let!(:vip) { Omni::ConversationLabel.create!(account: workspace, title: 'VIP Customer', color: '#1AB296', position: 1) }

    it 'adds a workspace label by title or slug once and records label_added as the AI Agent' do
      conversation = create_conversation
      call_tool('add_label', conversation, { label: 'vip customer' })
      expect(response.parsed_body).to eq('ok' => true, 'label' => 'VIP Customer', 'added' => true)
      expect(conversation.reload.cached_label_list_array).to eq([vip.slug])

      call_tool('add_label', conversation, { label: vip.slug })
      expect(response.parsed_body['added']).to be(false)

      event = Omni::ConversationEvent.find_by!(conversation_id: conversation.id, event_type: 'label_added')
      expect(event.metadata).to include('label_slug' => vip.slug, 'actor_name' => 'AI Agent: Sales')
    end

    it 'refuses an unknown label and lists the ones that exist' do
      call_tool('add_label', create_conversation, { label: 'Gold' })
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body).to include('ok' => false, 'error' => 'label_not_found', 'available' => ['VIP Customer'])
      expect(Omni::AuditLog.where(action: 'ai_tool.add_label').last.metadata).to include('ok' => false, 'error' => 'label_not_found')
    end
  end

  describe 'create_ticket' do
    it 'opens a ticket linked to the conversation with the AI Agent as creator' do
      conversation = create_conversation
      call_tool('create_ticket', conversation, { subject: 'Refund order 1001', description: "Paid twice\n<b>urgent</b>",
                                                 type: 'complaint', priority: 'high' })

      expect(response).to have_http_status(:ok)
      ticket = Omni::Ticket.find(response.parsed_body.dig('ticket', 'id'))
      expect(response.parsed_body['ticket']).to include('number' => ticket.display_number, 'type' => 'complaint', 'priority' => 'high')
      expect(ticket.conversation_id).to eq(conversation.id)
      expect(ticket.contact_id).to eq(conversation.contact_id)
      expect(ticket.created_by_user_id).to be_nil
      expect(ticket.description_html).to include('&lt;b&gt;urgent&lt;/b&gt;')
      event = Omni::ConversationEvent.find_by!(conversation_id: conversation.id, event_type: 'ticket_created')
      expect(event.summary).to eq("AI Agent: Sales created ticket #{ticket.display_number}")
    end

    it 'refuses an unknown type and a conversation a human holds, queued or assigned' do
      conversation = create_conversation
      call_tool('create_ticket', conversation, { subject: 'X', type: 'gossip' })
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['error']).to eq('invalid_type')

      Omni::RoutingEngine.new(account: workspace).route_conversation!(conversation, workgroup: support)
      call_tool('create_ticket', conversation, { subject: 'X' })
      expect(response).to have_http_status(:conflict)
      expect(response.parsed_body['error']).to eq('human_holds')

      agent = User.create!(email: 'tools.agent@demo.local', name: 'Tools Agent', password: "TestPass1!#{SecureRandom.hex(4)}",
                           confirmed_at: Time.current)
      AccountUser.create!(account: workspace, user: agent, role: :agent)
      conversation.update!(assignee: agent)
      call_tool('create_ticket', conversation, { subject: 'X' })
      expect(response).to have_http_status(:conflict)
      expect(response.parsed_body['error']).to eq('human_holds')
      expect(Omni::Ticket.where(conversation_id: conversation.id)).to be_empty
    end

    it 'returns the same ticket when omni-ai retries the same run, and audits it in the same transaction' do
      conversation = create_conversation
      call_tool('create_ticket', conversation, { subject: 'Refund order 1001' })
      first_id = response.parsed_body.dig('ticket', 'id')
      call_tool('create_ticket', conversation, { subject: 'Refund order 1001' })

      expect(response.parsed_body.dig('ticket', 'id')).to eq(first_id)
      expect(response.parsed_body['duplicate']).to be(true)
      expect(Omni::Ticket.where(conversation_id: conversation.id).count).to eq(1)

      post '/api/omni/internal/v1/ai_tools/create_ticket',
           params: { conversation_id: conversation.id, agent_id: 7, agent_name: 'Sales', run_id: 'run-43',
                     arguments: { subject: 'Refund order 1001' } },
           headers: service_headers(workspace.id), as: :json
      expect(Omni::Ticket.where(conversation_id: conversation.id).count).to eq(2)
    end

    it 'rolls the ticket back when its audit row cannot be written' do
      conversation = create_conversation
      allow(Omni::AuditLog).to receive(:record!).and_call_original
      allow(Omni::AuditLog).to receive(:record!).with(hash_including(action: 'ai_tool.create_ticket'))
                                                .and_raise(ActiveRecord::StatementInvalid)

      call_tool('create_ticket', conversation, { subject: 'Lost audit' })
      expect(response).to have_http_status(:internal_server_error)
      expect(Omni::Ticket.where(conversation_id: conversation.id)).to be_empty
    end
  end

  describe 'lookup_contact' do
    let!(:known) do
      Contact.create!(account: workspace, name: 'Karim Fake', email: 'karim.fake@example.test', phone_number: '+15550001234')
    end

    let(:own_row) do
      { 'id' => known.id, 'name' => 'Karim Fake', 'is_conversation_contact' => true, 'email' => 'karim.fake@example.test',
        'phone_number' => '+15550001234', 'open_tickets' => 0 }
    end

    it "returns details only for the conversation's own contact, by email, phone or exact name, never across workspaces" do
      Contact.create!(account: other_workspace, name: 'Karim Fake', email: 'karim.fake@example.test')
      conversation = create_conversation(contact: known)

      call_tool('lookup_contact', conversation, { email: 'KARIM.FAKE@example.test' })
      expect(response.parsed_body['matches']).to eq([own_row])

      call_tool('lookup_contact', conversation, { phone: '+1 555 000 1234' })
      expect(response.parsed_body['matches']).to eq([own_row])

      call_tool('lookup_contact', conversation, { name: 'karim fake' })
      expect(response.parsed_body['matches']).to eq([own_row])

      # No substring scan: a partial name finds nothing.
      call_tool('lookup_contact', conversation, { name: 'karim' })
      expect(response.parsed_body).to include('count' => 0, 'matches' => [])

      call_tool('lookup_contact', conversation, {})
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['error']).to eq('missing_query')
    end

    it "returns only the id of another customer's contact" do
      stranger = Contact.create!(account: workspace, name: 'Nour Fake', email: 'nour.fake@example.test', phone_number: '+15550009999')
      conversation = create_conversation(contact: known)

      [{ email: 'nour.fake@example.test' }, { phone: '+15550009999' }, { name: 'Nour Fake' }].each do |query|
        call_tool('lookup_contact', conversation, query)
        expect(response.parsed_body['matches']).to eq([{ 'id' => stranger.id, 'is_conversation_contact' => false }])
      end
    end
  end

  describe 'send_carousel' do
    let(:cards) do
      [{ title: 'Blue Shirt', subtitle: '250 EGP', url: 'https://shop.example.test/blue', image_url: 'https://shop.example.test/b.png' },
       { title: 'Red Shirt' }]
    end

    it 'sends cards on a channel that renders them' do
      conversation = create_conversation
      call_tool('send_carousel', conversation, { text: 'Two options', cards: cards })

      expect(response.parsed_body).to include('ok' => true, 'delivered_as' => 'cards')
      message = Message.find(response.parsed_body['message_id'])
      expect(message.content_type).to eq('cards')
      expect(message.outgoing?).to be(true)
      expect(message.sender.name).to eq('AI Agent: Sales')
      expect(message.content_attributes['ai_run_id']).to eq('run-42')
      items = message.content_attributes['items']
      expect(items.size).to eq(2)
      expect(items.first.with_indifferent_access).to include(title: 'Blue Shirt', description: '250 EGP')
      expect(items.first.with_indifferent_access[:actions].first).to include('type' => 'link', 'uri' => 'https://shop.example.test/blue')
      expect(items.last.with_indifferent_access[:actions].first).to include('type' => 'postback', 'payload' => 'Red Shirt')
    end

    it 'falls back to numbered text elsewhere and refuses bad cards' do
      conversation = create_conversation(inbox: api_inbox)
      call_tool('send_carousel', conversation, { text: 'Two options', cards: cards })

      expect(response.parsed_body['delivered_as']).to eq('text')
      message = Message.find(response.parsed_body['message_id'])
      expect(message.content_type).to eq('text')
      expect(message.content).to eq("Two options\n\n1. Blue Shirt - 250 EGP (https://shop.example.test/blue)\n2. Red Shirt")

      call_tool('send_carousel', conversation, { cards: [{ subtitle: 'no title' }] })
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['error']).to eq('invalid_cards')
    end

    it 'refuses card links and images that are not http or https' do
      conversation = create_conversation
      [{ title: 'A', url: 'javascript:alert(1)' }, { title: 'B', image_url: 'data:image/png;base64,AAAA' },
       { title: 'C', url: 'ftp://shop.example.test/x' }].each do |bad|
        call_tool('send_carousel', conversation, { cards: [bad, { title: 'Fine' }] })
        expect(response).to have_http_status(:unprocessable_entity)
        expect(response.parsed_body['error']).to eq('invalid_cards')
      end
      expect(conversation.messages.where(sender_type: 'AgentBot')).to be_empty
    end
  end
end
