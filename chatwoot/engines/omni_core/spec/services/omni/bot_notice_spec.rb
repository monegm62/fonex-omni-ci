# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A27: Meta wants customers told that a machine answers, wherever the law does.
RSpec.describe 'The notice that a machine answers' do
  include ActiveSupport::Testing::TimeHelpers

  let(:account) { Account.create!(name: 'Notice demo') }
  let(:setting) { Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id) }
  let(:actor) { Omni::AiActor.for(account: account, agent_id: 7, agent_name: 'Shop') }
  let(:web) do
    Omni::ChannelProvisioner.new(account: account).create!(kind: 'webchat', attrs: { name: 'Notice Web', tag: 'notice_web' }).inbox
  end
  let(:conversation) do
    contact = Contact.create!(account: account, name: 'Mona')
    link = ContactInbox.create!(contact: contact, inbox: web, source_id: SecureRandom.hex(8))
    Conversation.create!(account: account, inbox: web, contact: contact, contact_inbox: link)
  end
  let(:notice) { 'You are talking to an automated assistant. You can ask for a person at any time.' }

  around do |example|
    previous = ActiveJob::Base.queue_adapter
    ActiveJob::Base.queue_adapter = :test
    example.run
  ensure
    ActiveJob::Base.queue_adapter = previous
  end

  def reply(text) = Omni::AiMessagePoster.new(conversation: conversation, actor: actor).reply!(text)
  def sent = conversation.messages.where(message_type: :outgoing, private: false).order(:id).pluck(:content)

  it 'is not sent while the switch is Off, which it is by default' do
    reply('Hello')
    expect(sent).to eq(['Hello'])
  end

  context 'when the switch is On' do
    before { setting.update!(bot_notice_enabled: true) }

    it 'goes before the first automatic message, in the same send job, and not before the second' do
      answer = nil
      expect { answer = reply('Hello') }.to have_enqueued_job(Omni::SendFlowBatchJob).once
      reply('Anything else?')

      expect(answer.content).to eq('Hello')
      expect(sent).to eq([notice, 'Hello', 'Anything else?'])
    end

    it "does not take the product's own lines for a person" do
      reply('One')
      [{ 'omni_kind' => 'out_of_hours' }, { 'omni_kind' => 'stop_question' }, { 'omni_automated' => true }].each do |mark|
        conversation.messages.create!(account: account, inbox: web, message_type: :outgoing, content: 'Our line', content_attributes: mark)
      end
      reply('Two')

      expect(sent.count(notice)).to eq(1)
    end

    it 'comes again after a person wrote, and after a day' do
      reply('One')
      person = User.create!(name: 'Sales', email: 'notice.sales@demo.local', password: 'Password123!')
      conversation.messages.create!(account: account, inbox: web, message_type: :outgoing, content: 'Mona here', sender: person)
      reply('Two')
      travel_to(25.hours.from_now) { reply('Three') }

      expect(sent).to eq([notice, 'One', 'Mona here', notice, 'Two', notice, 'Three'])
    end

    it "goes before a flow's messages, in the workspace's words and the customer's language" do
      setting.update!(auto_reply_texts: { 'ar' => { 'bot_notice' => 'مساعد آلي' } })
      conversation.contact.update!(additional_attributes: { 'language' => 'ar' })
      Omni::FlowWorkspace.for_account!(account.id).update!(active: true)
      flow = Struct.new(:agent_bot, :run_id).new(actor.agent_bot, 41)
      messages = Omni::FlowMessagePoster.new(conversation: conversation, actor: flow).post!([{ 'kind' => 'text', 'text' => 'Hi' }])

      expect(messages.map(&:content)).to eq(['Hi'])
      expect(sent).to eq(['مساعد آلي', 'Hi'])
    end
  end
end
