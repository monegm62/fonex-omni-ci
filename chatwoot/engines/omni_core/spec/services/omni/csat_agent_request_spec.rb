# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# "Talk to a person" after a Not satisfied rating: the same conversation opens again, with its
# history, in its own workgroup, and no bot answers first.
RSpec.describe Omni::Csat::AgentRequest do
  include ActiveSupport::Testing::TimeHelpers
  include ActiveJob::TestHelper

  let!(:workspace) { Account.create!(name: 'Acme Ask Again') }
  let!(:setting) { Omni::WorkspaceSetting.create!(account: workspace, csat_survey_enabled: true, csat_agent_request_enabled: true) }
  let!(:agent) { create(:user, account: workspace) }
  let(:number) { '201000000011' }
  let(:inbox) do
    channel = create(:channel_whatsapp, account: workspace, provider: 'whatsapp_cloud', sync_templates: false,
                                        validate_provider_config: false)
    Omni::ChannelConfig.create!(account: workspace, inbox: channel.inbox, channel_kind: 'whatsapp_cloud', tag: 'ask_wa', brand_label: 'x')
    channel.inbox
  end
  let(:support) { workgroup!('Support') }
  let(:sales) { workgroup!('Sales') }
  # The rule of the channel names another workgroup than the one the conversation was in.
  let!(:rule) { Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: sales, name: 'All', enabled: true, position: 0) }
  let(:conversation) do
    contact = Contact.create!(account: workspace, name: 'Mona Fake')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: number)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: link, assignee: agent,
                         team_id: support.chatwoot_team_id).tap do |chat|
      say(chat, :incoming, sender: contact)
      say(chat, :outgoing, sender: agent)
      chat.resolved!
      resolved_event!(chat)
    end
  end
  let!(:survey) do
    Omni::CsatSurveyJob.perform_now(conversation.id, agent.id)
    conversation.messages.reload.input_csat.last
  end

  after { Redis::Alfred.scan_each(match: 'MESSAGE_SOURCE_KEY::*') { |key| Redis::Alfred.delete(key) } }

  def workgroup!(name)
    team = Team.create!(account: workspace, name: name.downcase)
    team.add_members([agent.id])
    Omni::Workgroup.create!(account: workspace, name: name, chatwoot_team: team, priority: 5, routing_strategy: 'least_busy',
                            max_concurrent_conversations: 5, handover_timeout_sec: 0)
  end

  def say(chat, type, sender:, **attrs)
    chat.messages.create!(account: workspace, inbox: chat.inbox, message_type: type, sender: sender, content: 'Text', **attrs)
  end

  def resolved_event!(chat)
    Omni::ConversationEvent.record!(account: workspace, conversation: chat, event_type: 'resolved', summary: 'Resolved')
  end

  def press(choice, from: number, id: "wamid.#{SecureRandom.hex(4)}")
    message = { from: from, id: id, timestamp: Time.current.to_i.to_s, type: 'interactive',
                interactive: { type: 'button_reply',
                               button_reply: { id: "omni_csat:#{survey.id}:#{choice}", title: 'Talk to a person' } } }
    params = { object: 'whatsapp_business_account',
               entry: [{ changes: [{ value: { contacts: [{ profile: { name: 'Mona' }, wa_id: from }], messages: [message] } }] }] }
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: inbox, params: params.with_indifferent_access).perform
  end

  def offers
    conversation.messages.reload.template.where(content_type: 'input_select')
  end

  def queued_in
    Omni::QueueEntry.where(conversation_id: conversation.id).active.map(&:workgroup)
  end

  describe 'the offer' do
    it 'comes with the thanks after Not satisfied, as a WhatsApp button' do
      press('not_satisfied')

      offer = offers.sole
      expect(offer.content).to eq('Thank you for submitting the rating')
      answer = { status: 200, body: { messages: [{ id: 'wamid.offer' }] }.to_json, headers: { 'Content-Type' => 'application/json' } }
      request = stub_request(:post, %r{/messages\z}).to_return(answer)
      inbox.channel.provider_service.send_message(number, offer)
      expect(request.with do |sent|
        action = JSON.parse(JSON.parse(sent.body).dig('interactive', 'action'))
        action['buttons'].map { |b| b['reply'].values_at('id', 'title') } == [["omni_csat:#{survey.id}:agent", 'Talk to a person']]
      end).to have_been_made
    end

    it 'comes once when a satisfied customer changes the rating, and never after Satisfied' do
      press('satisfied')
      expect(offers).to be_empty

      press('not_satisfied')
      press('satisfied')
      press('not_satisfied')

      expect(offers.count).to eq(1)
    end

    it 'has a title each channel accepts' do
      expect(Omni::Csat::TEXTS.values.pluck(:agent)).to all(satisfy { |title| title.length <= 20 })
    end

    it 'is not made while its switch or the survey is Off' do
      setting.update!(csat_agent_request_enabled: false)
      press('not_satisfied')

      expect(offers).to be_empty
      expect(conversation.messages.template.last.content).to eq('Thank you for submitting the rating')
    end
  end

  describe 'the press' do
    before { press('not_satisfied') }

    it 'opens the same conversation in its own workgroup, not the one of the channel' do
      expect(conversation.reload.assignee_id).to eq(agent.id)
      press('agent', id: 'wamid.ask')

      expect(Conversation.where(account_id: workspace.id).count).to eq(1)
      expect(conversation.reload).to be_open
      expect(conversation.assignee_id).to be_nil # not Ready
      expect(queued_in).to eq([support])
      asked = conversation.messages.incoming.last
      expect(asked.attributes.slice('content', 'source_id', 'sender_id'))
        .to eq('content' => 'Talk to a person', 'source_id' => 'wamid.ask', 'sender_id' => conversation.contact_id)
      expect(conversation.waiting_since).to be_present
      event = Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'reopened').sole
      expect(event.metadata).to eq('reason' => 'asked_for_person', 'message_id' => survey.id, 'agent_id' => agent.id)
    end

    it 'reaches the same workgroup when the first try to route it failed' do
      allow(Omni::RoutingEngine).to receive(:new).and_raise(ActiveRecord::Deadlocked)
      press('agent')
      expect(queued_in).to be_empty

      allow(Omni::RoutingEngine).to receive(:new).and_call_original
      Omni::ConversationRouteRetryJob.perform_now(workspace.id, conversation.id)
      expect(queued_in).to eq([support])
    end

    describe 'when the agent who was rated is Ready' do
      let(:colleague) { create(:user, account: workspace) }

      def member!(user, routable: true)
        support.chatwoot_team.add_members([user.id])
        Omni::WorkgroupMember.create!(workgroup: support, user: user, routable: routable)
      end

      def ready!(user)
        Omni::AgentState.find_or_initialize_by(account: workspace, user: user).update!(state: 'ready', since: Time.current)
        member!(user) unless Omni::WorkgroupMember.exists?(workgroup: support, user: user)
      end

      def drain! = Omni::RoutingEngine.new(account: workspace).drain_workgroup!(support)

      def entry = Omni::QueueEntry.where(conversation_id: conversation.id).active.sole

      before { ready!(agent) }

      it 'goes to a colleague of the workgroup' do
        ready!(colleague)
        press('agent')

        expect(conversation.reload.assignee_id).to eq(colleague.id)
      end

      it 'waits in the queue of the workgroup while its other agents are away, also at the next tries' do
        member!(colleague)
        press('agent')
        2.times { drain! }

        expect(conversation.reload.assignee_id).to be_nil
        expect(entry).to have_attributes(status: 'queued', workgroup_id: support.id)

        ready!(colleague)
        drain!
        expect(conversation.reload.assignee_id).to eq(colleague.id)
      end

      it 'does not come to them when the colleague misses it' do
        ready!(colleague)
        press('agent')
        entry.update!(handover_deadline_at: 1.minute.ago)
        Omni::RoutingEngine.new(account: workspace).sweep_handover_timeouts!

        expect(conversation.reload.assignee_id).to eq(colleague.id) # a new round, still without the rated agent
      end

      it 'does not come to them after a transfer made a new place in the queue' do
        ready!(colleague)
        press('agent')
        Omni::QueueEntry.where(conversation_id: conversation.id).delete_all
        Omni::InboxTransferService.new(account: workspace, user: agent)
                                  .transfer!(conversation.reload, target_type: 'agent', target_id: colleague.id)
        Omni::AgentState.find_by!(user: colleague).update!(state: 'offline')
        entry.update!(handover_deadline_at: 1.minute.ago)
        Omni::RoutingEngine.new(account: workspace).sweep_handover_timeouts!

        expect(conversation.reload.assignee_id).to be_nil
        expect(entry.status).to eq('queued')
      end

      describe 'and nobody else can ever get it' do
        after { expect(conversation.reload.assignee_id).to eq(agent.id) }

        it 'goes to them in a workgroup of one' do
          press('agent')
        end

        it 'does not count a member who gets no chats' do
          member!(colleague, routable: false)
          press('agent')
        end

        it 'does not count a member who left the workspace' do
          member!(colleague)
          Omni::WorkspaceMembership.create!(account: workspace, user: colleague, role: 'agent', removed_at: Time.current)
          press('agent')
        end

        it 'does not count a colleague whose limit for this kind of channel is zero' do
          member!(colleague)
          Omni::WorkspaceMembership.create!(account: workspace, user: colleague, role: 'agent', capacity: { 'chat' => 0 })
          setting.update!(check_on_agents_capacity: true)
          press('agent')
        end

        it 'does not count a colleague without the skill the chat needs' do
          support.update!(routing_strategy: 'skill')
          rule.update!(workgroup: support, conditions: { 'required_skills' => ['billing'] })
          conversation.update_columns(team_id: nil)
          member!(colleague)
          Omni::WorkgroupMember.find_by!(workgroup: support, user: agent).update!(skills: ['billing'])
          press('agent')
        end
      end

      it 'lets them take it by hand' do
        member!(colleague)
        press('agent')
        Omni::InboxActionService.new(account: workspace, user: agent, role: 'agent').join!(conversation.reload)

        expect(conversation.reload.assignee_id).to eq(agent.id)
      end

      it 'leaves it with them after a snooze when they took it by hand' do
        member!(colleague)
        press('agent')
        inbox_actions = Omni::InboxActionService.new(account: workspace, user: agent, role: 'agent')
        inbox_actions.join!(conversation.reload)
        inbox_actions.snooze!(conversation, snoozed_until: 1.hour.from_now.iso8601)
        inbox_actions.unsnooze!(conversation)

        expect(conversation.reload.assignee_id).to eq(agent.id)
      end
    end

    it 'keeps bots away until the next resolve' do
      rule.destroy!
      conversation.update!(team_id: nil, assignee_id: nil)
      press('agent')
      expect(Omni::AiChannelRuntime.held_by_human?(conversation.reload)).to be(true)

      travel_to(1.minute.from_now) do
        conversation.resolved!
        resolved_event!(conversation)
        expect(Omni::AiChannelRuntime.held_by_human?(conversation.reload)).to be(false)
      end
    end

    it 'lets an agent answer: the press counts as a message of the customer' do
      travel_to(23.hours.from_now) { press('agent') }

      travel_to(26.hours.from_now) { expect(conversation.reload.can_reply?).to be(true) }
    end

    it 'does it once for two presses at the same time' do
      2.times { described_class.call(Message.find(survey.id)) }

      expect(conversation.messages.reload.incoming.where(content: 'Talk to a person').count).to eq(1)
      expect(queued_in.size).to eq(1)
    end

    it 'is an ordinary message when it is too late, switched off, or the conversation is open' do
      setting.update!(csat_agent_request_enabled: false)
      expect(Omni::Csat.consume(inbox, "omni_csat:#{survey.id}:agent", sender_id: number)).to be(false)
      setting.update!(csat_agent_request_enabled: true)
      travel_to(25.hours.from_now) do
        expect(Omni::Csat.consume(inbox, "omni_csat:#{survey.id}:agent", sender_id: number)).to be(false)
      end
      press('agent')
      expect { press('agent') }.to change { conversation.messages.incoming.count }.by(1)
      expect(Conversation.where(account_id: workspace.id).count).to eq(1)
    end

    it 'is refused for another customer, a blocked one and in another company' do
      expect(Omni::Csat.consume(inbox, "omni_csat:#{survey.id}:agent", sender_id: '201999999999')).to be(false)
      other = create(:inbox, account: create(:account))
      expect(Omni::Csat.consume(other, "omni_csat:#{survey.id}:agent", sender_id: number)).to be(false)
      conversation.contact.update!(blocked: true)
      expect(described_class.call(Message.find(survey.id))).to be(false)
      expect(conversation.reload).to be_resolved
    end
  end

  # A contact known by a user ID: the press names the thank-you message, and another sender than the one stored.
  it 'finds the conversation of a WhatsApp user ID by the message that was answered' do
    press('not_satisfied')
    offers.sole.update!(source_id: 'wamid.thanks')
    conversation.contact_inbox.update_columns(source_id: 'EG.1234567890')
    payload = "omni_csat:#{survey.id}:agent"

    expect(Omni::Csat.consume(inbox, payload, sender_id: number, reply_to: 'wamid.of-something-else')).to be(false)
    expect(Omni::Csat.consume(inbox, payload, sender_id: nil, reply_to: 'wamid.thanks')).to be(true)
    expect(conversation.reload).to be_open
    expect(conversation.messages.incoming.last.content).to eq('Talk to a person')
  end

  it 'keeps the e-mail thread: the press carries the id of the last e-mail' do
    conversation.messages.incoming.last.update!(content_attributes: { 'email' => { 'message_id' => 'first@example.test' } })
    press('not_satisfied')
    press('agent')

    expect(conversation.messages.incoming.last.content_attributes.dig('email', 'message_id')).to eq('first@example.test')
  end

  it 'may be asked again when the conversation was closed without an event of ours' do
    press('not_satisfied')
    press('agent')
    travel_to(1.minute.from_now) { conversation.reload.update!(status: :resolved) }

    travel_to(2.minutes.from_now) do
      expect(described_class.open?(Message.find(survey.id))).to be(true)
      expect(described_class.call(Message.find(survey.id))).to be(true)
    end
    expect(conversation.reload).to be_open
    expect(conversation.messages.incoming.where(content: 'Talk to a person').count).to eq(2)
  end

  it 'uses the hours of its own workgroup for the out-of-hours reply, not those of the rule' do
    # As it is read while the press is stored: asked for, and still resolved.
    before = Omni::OutOfHoursReplyService.new(conversation: conversation.reload).send(:workgroup)
    Omni::ConversationEvent.record!(account: workspace, conversation: conversation, event_type: 'reopened', summary: 'x',
                                    metadata: { 'reason' => 'asked_for_person' })

    expect(before).to eq(sales)
    expect(Omni::OutOfHoursReplyService.new(conversation: conversation).send(:workgroup)).to eq(support)
  end

  it 'needs a Not satisfied rating' do
    expect(described_class.call(survey)).to be(false)
    press('satisfied')
    expect(described_class.call(Message.find(survey.id))).to be(false)
  end
end
