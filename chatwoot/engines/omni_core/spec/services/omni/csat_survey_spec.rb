# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Customer satisfaction survey: when it is sent, what each channel gets, and how a pressed button
# is recorded without becoming a customer message.
RSpec.describe Omni::Csat do
  include ActiveSupport::Testing::TimeHelpers
  include ActiveJob::TestHelper

  let!(:workspace) { Account.create!(name: 'Acme Survey') }
  let!(:setting) { Omni::WorkspaceSetting.create!(account: workspace, csat_survey_enabled: true) }
  let!(:agent) { create(:user, account: workspace) }

  before { allow(Facebook::Messenger::Subscriptions).to receive(:subscribe).and_return(true) }

  def configure!(inbox, kind)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: kind, tag: "csat_#{kind}", brand_label: kind)
  end

  let(:web_inbox) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Survey Web', tag: 'survey_web' }).inbox
  end
  let(:whatsapp_inbox) do
    channel = create(:channel_whatsapp, account: workspace, provider: 'whatsapp_cloud', sync_templates: false,
                                        validate_provider_config: false)
    channel.inbox.tap { |inbox| configure!(inbox, 'whatsapp_cloud') }
  end
  let(:messenger_inbox) do
    channel = create(:channel_facebook_page, account: workspace, inbox: nil)
    create(:inbox, account: workspace, channel: channel).tap { |inbox| configure!(inbox, 'messenger') }
  end
  let(:instagram_inbox) { create(:channel_instagram, account: workspace).inbox.tap { |inbox| configure!(inbox, 'instagram_dm') } }
  let(:email_inbox) { create(:channel_email, account: workspace).inbox }

  def conversation_on(inbox, source_id: SecureRandom.hex(8), contact: nil)
    contact ||= Contact.create!(account: workspace, name: 'Mona Fake', email: "#{SecureRandom.hex(4)}@example.test")
    link = ContactInbox.find_by(contact: contact, inbox: inbox) ||
           ContactInbox.create!(contact: contact, inbox: inbox, source_id: source_id)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: link, assignee: agent)
  end

  def say(conversation, type, sender:, **attrs)
    conversation.messages.create!(account: workspace, inbox: conversation.inbox, message_type: type, sender: sender,
                                  content: 'Text', **attrs)
  end

  # A conversation with a customer message and an agent's reply, then resolved.
  def answered_and_resolved(inbox, **)
    conversation_on(inbox, **).tap do |conversation|
      say(conversation, :incoming, sender: conversation.contact)
      say(conversation, :outgoing, sender: agent)
      conversation.resolved!
    end
  end

  def send_survey(conversation)
    Omni::CsatSurveyJob.perform_now(conversation.id, agent.id)
    conversation.messages.reload.input_csat.last
  end

  def surveys
    Message.input_csat.where(account_id: workspace.id)
  end

  describe 'when it is sent' do
    it 'sends one survey in the customer language, remembering the agent' do
      conversation = answered_and_resolved(web_inbox)
      conversation.update!(additional_attributes: { 'visitor_locale' => 'ar' })

      survey = send_survey(conversation)
      send_survey(conversation)

      expect(surveys.count).to eq(1)
      expect(survey).to be_template
      expect(survey.content).to eq('قيم محادثتك')
      expect(survey.content_attributes['items'].pluck('title')).to eq(['😍 راضي', '😡 غير راضي'])
      expect(survey.additional_attributes['omni_csat_agent_id']).to eq(agent.id)
      expect(conversation.reload).to be_resolved
    end

    it 'sends nothing while the switch is off' do
      setting.update!(csat_survey_enabled: false)

      send_survey(answered_and_resolved(web_inbox))

      expect(surveys).to be_empty
    end

    it 'sends nothing when only the bot or a private note answered' do
      conversation = conversation_on(web_inbox)
      say(conversation, :incoming, sender: conversation.contact)
      say(conversation, :outgoing, sender: create(:agent_bot, account: workspace))
      say(conversation, :outgoing, sender: agent, private: true)
      conversation.resolved!

      send_survey(conversation)

      expect(surveys).to be_empty
    end

    it 'does not count an agent reply from before the previous resolve' do
      conversation = answered_and_resolved(web_inbox)
      Omni::ConversationEvent.record!(account: workspace, conversation: conversation, event_type: 'resolved', summary: 'Resolved')
      travel_to(2.days.from_now) do
        conversation.open!
        conversation.resolved!
        send_survey(conversation)
      end

      expect(surveys).to be_empty
    end

    it 'does not ask the same customer again within 24 hours in the same channel' do
      first = answered_and_resolved(web_inbox)
      send_survey(first)
      send_survey(answered_and_resolved(web_inbox, contact: first.contact))
      expect(surveys.count).to eq(1)

      travel_to(25.hours.from_now) { send_survey(answered_and_resolved(web_inbox, contact: first.contact)) }
      expect(surveys.count).to eq(2)
    end

    it 'sends nothing outside the WhatsApp reply window and records why' do
      conversation = answered_and_resolved(whatsapp_inbox, source_id: '201000000001')

      travel_to(25.hours.from_now) { send_survey(conversation) }

      expect(surveys).to be_empty
      event = Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'csat_not_sent').last
      expect(event.metadata).to eq('reason' => 'reply_window_closed')
    end

    it 'sends nothing on a channel without support, comments included' do
      comments = create(:inbox, account: workspace, channel: create(:channel_api, account: workspace))
      configure!(comments, 'facebook_comments')

      send_survey(answered_and_resolved(comments))

      expect(surveys).to be_empty
    end

    it 'replaces the per-inbox Chatwoot survey instead of adding a second one' do
      web_inbox.update!(csat_survey_enabled: true)
      conversation = answered_and_resolved(web_inbox)

      CsatSurveyService.new(conversation: conversation).perform
      expect(surveys).to be_empty

      setting.update!(csat_survey_enabled: false)
      CsatSurveyService.new(conversation: conversation).perform
      expect(surveys.count).to eq(1)
    end
  end

  describe 'what each channel gets' do
    it 'sends WhatsApp reply buttons that name the survey' do
      conversation = answered_and_resolved(whatsapp_inbox, source_id: '201000000002')
      survey = send_survey(conversation)
      request = stub_request(:post, %r{/123456789/messages\z})
                .to_return(status: 200, body: { messages: [{ id: 'wamid.survey' }] }.to_json,
                           headers: { 'Content-Type' => 'application/json' })

      whatsapp_inbox.channel.provider_service.send_message('201000000002', survey)

      expect(request.with do |sent|
        action = JSON.parse(JSON.parse(sent.body).dig('interactive', 'action'))
        buttons = action['buttons'].map { |b| b['reply'].values_at('id', 'title') }
        buttons == [["omni_csat:#{survey.id}:satisfied", '😍 Satisfied'], ["omni_csat:#{survey.id}:not_satisfied", '😡 Not satisfied']]
      end).to have_been_made
    end

    it 'sends Messenger quick replies that name the survey' do
      bot = class_double(Facebook::Messenger::Bot).as_stubbed_const
      sent = []
      allow(bot).to receive(:deliver) do |params, **|
        sent << params
        { message_id: 'mid.survey' }.to_json
      end
      survey = send_survey(answered_and_resolved(messenger_inbox))

      Facebook::SendOnFacebookService.new(message: survey).perform

      replies = sent.last[:message][:quick_replies]
      expect(replies.pluck(:payload)).to eq(["omni_csat:#{survey.id}:satisfied", "omni_csat:#{survey.id}:not_satisfied"])
      expect(sent.last[:message][:text]).to eq('Rate your conversation')
    end

    it 'sends Instagram quick replies that name the survey' do
      survey = send_survey(answered_and_resolved(instagram_inbox))
      request = stub_request(:post, %r{graph\.instagram\.com/.+/messages})
                .to_return(status: 200, body: { message_id: 'mid.ig' }.to_json, headers: { 'Content-Type' => 'application/json' })

      Instagram::SendOnInstagramService.new(message: survey).perform

      expect(request.with { |sent| sent.body.to_s.include?('omni_csat') }).to have_been_made
    end

    # 20 characters is what WhatsApp, Messenger and Instagram show on a button; Meta may count UTF-16 units.
    describe 'the button that asks for a person' do
      let(:title) { 'تحدث مع خدمة العملاء' }

      def offer_on(inbox, **)
        setting.update!(csat_agent_request_enabled: true)
        conversation = answered_and_resolved(inbox, **)
        conversation.update!(additional_attributes: { 'visitor_locale' => 'ar' })
        Omni::Csat::AnswerRecorder.new(send_survey(conversation)).record!('not_satisfied', thank: true)
        conversation.messages.reload.template.find_by!(content_type: 'input_select')
      end

      it 'fits in both languages' do
        titles = described_class::TEXTS.values.pluck(:agent)
        expect(titles).to eq(['Talk to a person', title])
        expect(titles.map { |text| text.encode('UTF-16LE').bytesize / 2 }).to all(be <= 20)
      end

      it 'is whole on WhatsApp' do
        offer = offer_on(whatsapp_inbox, source_id: '201000000021')
        sent = nil
        stub_request(:post, %r{/messages\z}).to_return do |request|
          sent = JSON.parse(JSON.parse(request.body).dig('interactive', 'action'))
          { status: 200, body: { messages: [{ id: 'wamid.ar' }] }.to_json, headers: { 'Content-Type' => 'application/json' } }
        end
        whatsapp_inbox.channel.provider_service.send_message('201000000021', offer)

        expect(sent['buttons'].map { |button| button.dig('reply', 'title') }).to eq([title])
      end

      it 'is whole on Messenger' do
        bot = class_double(Facebook::Messenger::Bot).as_stubbed_const
        sent = nil
        allow(bot).to receive(:deliver) { |params, **| { message_id: 'mid.ar' }.to_json.tap { sent = params } }
        Facebook::SendOnFacebookService.new(message: offer_on(messenger_inbox)).perform

        expect(sent[:message][:quick_replies].pluck(:title)).to eq([title])
      end

      it 'is whole on Instagram' do
        offer = offer_on(instagram_inbox)
        sent = nil
        stub_request(:post, %r{graph\.instagram\.com/.+/messages}).to_return do |request|
          sent = request.body.to_s
          { status: 200, body: { message_id: 'mid.ar' }.to_json, headers: { 'Content-Type' => 'application/json' } }
        end
        Instagram::SendOnInstagramService.new(message: offer).perform

        decoded = sent.start_with?('{') ? JSON.parse(sent).to_json : CGI.unescape(sent)
        expect(decoded.force_encoding('UTF-8')).to match(/#{title}(?:"|&|\z)/)
      end
    end

    it 'puts two page links in the e-mail and keeps them out of the stored message' do
      survey = send_survey(answered_and_resolved(email_inbox))

      with_modified_env(FRONTEND_URL: 'https://desk.example.test') do
        expect(survey.email_notifiable_message?).to be(true)
        html = survey.outgoing_content
        expect(html).to include('https://desk.example.test/api/omni/v1/csat-survey?token=', 'choice=satisfied', 'choice=not_satisfied')
        expect(survey.content).to eq('Rate your conversation')
        expect(survey.webhook_content).to eq('Rate your conversation')
      end
    end
  end

  it "points the recap e-mail of a web chat at this survey's page" do
    survey = send_survey(answered_and_resolved(web_inbox))

    expect(survey.conversation.csat_survey_link).to include('/api/omni/v1/csat-survey?token=')
  end

  describe 'a pressed button' do
    after { Redis::Alfred.scan_each(match: 'MESSAGE_SOURCE_KEY::*') { |key| Redis::Alfred.delete(key) } }

    let(:number) { '201000000003' }
    let(:conversation) { answered_and_resolved(whatsapp_inbox, source_id: number) }
    let!(:survey) { send_survey(conversation) }

    def press(choice, from: number, id: "wamid.#{SecureRandom.hex(4)}", context: nil)
      message = { from: from, id: id, timestamp: Time.current.to_i.to_s, type: 'interactive', context: context,
                  interactive: { type: 'button_reply', button_reply: { id: "omni_csat:#{survey.id}:#{choice}", title: 'x' } } }.compact
      params = { object: 'whatsapp_business_account',
                 entry: [{ changes: [{ value: { contacts: [{ profile: { name: 'Mona' }, wa_id: from }], messages: [message] } }] }] }
      Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: whatsapp_inbox, params: params.with_indifferent_access).perform
    end

    def responses
      CsatSurveyResponse.where(account_id: workspace.id)
    end

    it 'records the rating without storing a message, reopening, waiting or starting anything' do
      expect { press('satisfied') }.not_to have_enqueued_job(Omni::InboundDispatchJob)

      expect(responses.pluck(:rating, :assigned_agent_id, :contact_id)).to eq([[5, agent.id, conversation.contact_id]])
      expect(conversation.reload).to be_resolved
      expect(conversation.waiting_since).to be_nil
      expect(conversation.messages.incoming.count).to eq(1)
      expect(Conversation.where(account_id: workspace.id).count).to eq(1)
      expect(conversation.messages.template.last.content).to eq('Thank you for submitting the rating')
      event = Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'csat_rated').last
      expect(event.metadata['rating']).to eq('satisfied')
    end

    it 'keeps the last answer within 24 hours, thanks once and ignores later ones' do
      press('satisfied')
      press('not_satisfied')
      travel_to(25.hours.from_now) { press('satisfied') }

      expect(responses.pluck(:rating)).to eq([1])
      expect(conversation.messages.reload.where(content: 'Thank you for submitting the rating').count).to eq(1)
      expect(conversation.reload).to be_resolved
      expect(Conversation.where(account_id: workspace.id).count).to eq(1)
    end

    it 'does not let another customer rate it: their press is an ordinary message' do
      press('not_satisfied', from: '201999999999')

      expect(responses).to be_empty
      expect(Message.incoming.where(account_id: workspace.id).count).to eq(2)
    end

    it 'records a Messenger quick reply from the customer who got the survey only' do
      customer = conversation_on(messenger_inbox, source_id: 'psid-1').tap do |c|
        say(c, :incoming, sender: c.contact)
        say(c, :outgoing, sender: agent)
        c.resolved!
      end
      messenger_survey = send_survey(customer)
      payload = "omni_csat:#{messenger_survey.id}:not_satisfied"

      expect(described_class.consume(messenger_inbox, payload, sender_id: 'psid-2')).to be(false)
      expect(described_class.consume(whatsapp_inbox, payload, sender_id: 'psid-1')).to be(false)

      parser = Integrations::Facebook::MessageParser.new(
        { messaging: { sender: { id: 'psid-1' }, recipient: { id: 'page' },
                       message: { mid: 'mid.press', text: '😡 Not satisfied', quick_reply: { payload: payload } } } }.to_json
      )
      Messages::Facebook::MessageBuilder.new(parser, messenger_inbox).perform

      expect(responses.pluck(:rating, :message_id)).to eq([[1, messenger_survey.id]])
      expect(customer.reload).to be_resolved
      expect(customer.messages.incoming.count).to eq(1)
    end
  end
end
