# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review 2026-12-26, B1: one answer to "did a person write this?".
RSpec.describe Omni::MessageAuthor do
  def kind(message_type, sender_type = nil, content = {}, additional = {})
    described_class.kind(Message.new(message_type: message_type, sender_type: sender_type, content_attributes: content,
                                     additional_attributes: additional))
  end

  it 'knows a customer, a person and a bot' do
    expect(kind(:incoming, 'Contact')).to eq('customer')
    expect(kind(:outgoing, 'User')).to eq('person')
    expect(kind(:template, 'User')).to eq('person')
    expect(kind(:outgoing, nil, { 'external_echo' => true })).to eq('person')
    expect(kind(:outgoing, nil, { 'external_echo' => true, 'omni_echo_app' => described_class::PAGE_INBOX_APP.to_i })).to eq('person')
    expect(kind(:outgoing, 'AgentBot')).to eq('bot')
    expect(kind(:outgoing, 'AgentBot', { 'omni_automated' => true })).to eq('bot')
  end

  it 'calls everything automatic that nobody typed' do
    expect(kind(:outgoing, nil, { 'omni_kind' => 'out_of_hours' })).to eq('automatic')
    expect(kind(:outgoing, 'AgentBot', { 'omni_kind' => 'bot_notice' })).to eq('automatic')
    expect(kind(:outgoing, nil, { 'omni_kind' => 'stop_question', 'omni_automated' => true })).to eq('automatic')
    expect(kind(:outgoing, 'User', { 'automation_rule_id' => 5 })).to eq('automatic')
    expect(kind(:outgoing, 'User', {}, { 'campaign_id' => 9 })).to eq('automatic')
    expect(kind(:template, nil, { 'campaign_id' => 9 })).to eq('automatic')
    expect(kind(:outgoing, 'User', { 'omni_automated' => true })).to eq('automatic')
    expect(kind(:outgoing, nil, { 'external_echo' => true, 'omni_echo_app' => 42 })).to eq('automatic')
    expect(kind(:template)).to eq('automatic')
    expect(kind(:activity)).to eq('automatic')
  end

  it 'asks the database nothing' do
    message = Message.new(message_type: :outgoing, sender_type: 'User', sender_id: 1)
    queries = 0
    count = ->(*) { queries += 1 }
    ActiveSupport::Notifications.subscribed(count, 'sql.active_record') { described_class.kind(message) }
    expect(queries).to eq(0)
  end
end
