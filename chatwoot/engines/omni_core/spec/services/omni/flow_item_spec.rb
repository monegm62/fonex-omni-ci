# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Phase 8 S5: each contract Item in the form each channel can show.
RSpec.describe Omni::FlowItem do
  def buttons(count, **extra)
    (1..count).map { |i| { 'title' => "Choice #{i}", 'payload' => "p#{i}" }.merge(extra.stringify_keys) }
  end

  def message(item, channel)
    described_class.new(item).message_for(channel)
  end

  let(:choice) { { 'kind' => 'quick_replies', 'text' => 'Pick one', 'buttons' => buttons(2) } }

  it 'sends interactive choices on WhatsApp and Messenger' do
    %w[whatsapp facebook].each do |channel|
      result = message(choice, channel)
      expect(result[:content_type]).to eq('input_select')
      expect(result[:content]).to eq('Pick one')
      expect(result[:content_attributes]['items']).to eq([{ 'title' => 'Choice 1', 'value' => 'p1' },
                                                          { 'title' => 'Choice 2', 'value' => 'p2' }])
    end
  end

  it 'sends numbered text on web chat and Instagram, keeping the payloads for the answer' do
    %w[web_chat instagram].each do |channel|
      result = message(choice, channel)
      expect(result[:content_type]).to eq('text')
      expect(result[:content]).to eq("Pick one\n\n1. Choice 1\n2. Choice 2")
      expect(result[:content_attributes]['omni_flow_buttons'].pluck('payload')).to eq(%w[p1 p2])
    end
  end

  it 'falls back to numbered text when the choices break a channel limit' do
    expect(message(choice.merge('buttons' => buttons(11)), 'whatsapp')[:content_type]).to eq('text')
    expect(message(choice.merge('buttons' => buttons(14)), 'facebook')[:content_type]).to eq('text')
    long = [{ 'title' => 'x' * 30, 'payload' => 'p' }]
    expect(message(choice.merge('buttons' => long), 'whatsapp')[:content_type]).to eq('text')
  end

  it 'keeps the address of a link button by sending text' do
    link = [{ 'title' => 'Read', 'url' => 'https://example.com/a' }]
    expect(message(choice.merge('buttons' => link), 'facebook')[:content]).to eq("Pick one\n\nRead: https://example.com/a")
  end

  it 'numbers the buttons across cards and shows links without a number' do
    card = { 'title' => 'Plan A', 'subtitle' => 'Monthly', 'media_url' => 'https://example.com/a.png',
             'buttons' => [{ 'title' => 'Buy', 'payload' => 'a' }, { 'title' => 'Read', 'url' => 'https://example.com/a' }] }
    other = { 'title' => 'Plan B', 'buttons' => [{ 'title' => 'Buy', 'payload' => 'b' }] }
    result = message({ 'kind' => 'cards', 'cards' => [card, other] }, 'whatsapp')

    expect(result[:content]).to eq("Plan A\nMonthly\nhttps://example.com/a.png\n1. Buy\nRead: https://example.com/a\n\n" \
                                   "Plan B\n2. Buy")
  end

  it 'joins header, body and footer of a list and keeps the Instagram length limit' do
    list = { 'kind' => 'list', 'header' => 'Menu', 'body' => 'Choose', 'footer' => 'Any time', 'rows' => buttons(4) }
    expect(message(list, 'whatsapp')[:content]).to eq("Menu\n\nChoose\n\nAny time")
    expect(message({ 'kind' => 'text', 'text' => 'y' * 2000 }, 'instagram')[:content].length).to eq(1000)
  end

  it 'shows nothing for typing' do
    expect(message({ 'kind' => 'typing', 'on' => true }, 'whatsapp')).to be_nil
  end

  it 'refuses an item the contract does not allow' do
    [{ 'kind' => 'video' }, { 'kind' => 'text', 'text' => ' ' }, { 'kind' => 'buttons', 'buttons' => [] }, 'text',
     { 'kind' => 'buttons', 'buttons' => [{ 'title' => 1, 'payload' => 'p' }] }].each do |bad|
      expect { described_class.new(bad) }.to raise_error(Omni::FlowError)
    end
    script = { 'kind' => 'buttons', 'body' => 'b', 'buttons' => [{ 'title' => 'x', 'url' => 'javascript:alert(1)' }] }
    expect { message(script, 'web_chat') }.to raise_error(Omni::FlowError)
  end
end
