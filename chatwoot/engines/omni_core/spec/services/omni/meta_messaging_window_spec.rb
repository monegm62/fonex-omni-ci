# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Meta's window on Messenger (Instagram shares the guard): 24 hours for everything, 7 days with
# HUMAN_AGENT only for a reply a person typed in the inbox.
RSpec.describe 'Meta messaging window' do
  let(:account) { create(:account) }
  let(:agent) { create(:user, account: account) }
  let(:channel) { create(:channel_facebook_page, account: account) }
  let(:inbox) { create(:inbox, channel: channel, account: account) }
  let(:conversation) { create(:conversation, account: account, inbox: inbox) }
  let(:bot) { class_double(Facebook::Messenger::Bot).as_stubbed_const }

  before do
    allow(Facebook::Messenger::Subscriptions).to receive(:subscribe).and_return(true)
    allow(bot).to receive(:deliver).and_return({ message_id: 'mid.1' }.to_json)
    create(:message, message_type: :incoming, inbox: inbox, account: account, conversation: conversation)
    GlobalConfig.clear_cache
  end

  after { GlobalConfig.clear_cache }

  def outgoing(sender:, **attrs)
    create(:message, message_type: :outgoing, inbox: inbox, account: account, conversation: conversation, sender: sender, **attrs)
  end

  def deliver(message)
    Facebook::SendOnFacebookService.new(message: message).perform
    message.reload
  end

  def expect_blocked(message)
    expect(bot).not_to have_received(:deliver)
    expect(message.status).to eq('failed')
    expect(message.external_error).to eq(I18n.t('errors.messaging.outside_messaging_window'))
  end

  it 'blocks an AI reply posted after the window, e.g. a late approval' do
    travel_to(25.hours.from_now) { expect_blocked(deliver(outgoing(sender: create(:agent_bot, account: account)))) }
  end

  context 'with HUMAN_AGENT approved' do
    # A stored row wins over the environment, so the setting itself is written.
    before do
      InstallationConfig.where(name: 'ENABLE_MESSENGER_CHANNEL_HUMAN_AGENT').first_or_initialize.update!(value: true)
      GlobalConfig.clear_cache
    end

    it 'tags a reply the agent typed in the inbox' do
      travel_to(25.hours.from_now) { deliver(outgoing(sender: agent, additional_attributes: { typed_in_inbox: true })) }

      expect(bot).to have_received(:deliver).with(hash_including(tag: 'HUMAN_AGENT'), anything)
    end

    it 'blocks a macro or API message sent as the same user' do
      travel_to(25.hours.from_now) do
        expect_blocked(deliver(Messages::MessageBuilder.new(agent, conversation, { content: 'Canned', private: false }).perform))
      end
    end

    it 'ignores a typed_in_inbox claim that arrives in request parameters' do
      params = ActionController::Parameters.new(content: 'Script', typed_in_inbox: true)
      message = Messages::MessageBuilder.new(agent, conversation, params).perform

      expect(message.additional_attributes).not_to include('typed_in_inbox')
    end

    it 'blocks even a typed reply after 7 days' do
      travel_to(8.days.from_now) { expect_blocked(deliver(outgoing(sender: agent, additional_attributes: { typed_in_inbox: true }))) }
    end

    it 'keeps can_reply? at 24 hours for automated senders' do
      travel_to(25.hours.from_now) do
        expect(conversation.can_reply?).to be(true)
        expect(conversation.can_reply?(automated: true)).to be(false)
      end
    end
  end
end
