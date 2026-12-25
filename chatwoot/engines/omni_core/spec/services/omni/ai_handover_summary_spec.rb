# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Owner decision (wayfinder #21): the order-ids and what-was-tried lines of the handover note
# carry labels, in English and Arabic, and a line with nothing to show is left out entirely.
RSpec.describe Omni::AiHandoverSummary do
  let(:summary) do
    { 'intent' => 'Cancel order 100000101', 'ids' => %w[100000101 TRK-DEMO-0104], 'tried' => %w[find_order cancel_order],
      'language' => 'en' }
  end

  it 'labels the order numbers and what the AI tried' do
    expect(described_class.note_text(summary)).to eq(
      "Conversation Summary\nIntent: Cancel order 100000101\nLanguage: en\n" \
      "Order numbers: 100000101, TRK-DEMO-0104\nTried by AI: find_order, cancel_order"
    )
  end

  it 'leaves out a line that has nothing to show, label included' do
    text = described_class.note_text(summary.merge('ids' => [], 'tried' => []))
    expect(text).to eq("Conversation Summary\nIntent: Cancel order 100000101\nLanguage: en")
    expect(text).not_to include('Order numbers')
    expect(text).not_to include('Tried by AI')
  end

  # Owner labels of 2026-12-19 (wayfinder #21): every line in Arabic in an Arabic workspace.
  it 'writes the whole note in Arabic in an Arabic workspace' do
    expect(described_class.note_text(summary, locale: 'ar')).to eq(
      "ملخص المحادثة\nقصد العميل: Cancel order 100000101\nاللغة: en\n" \
      "أرقام الطلبات: 100000101, TRK-DEMO-0104\nما جرّبه الذكاء الاصطناعي: find_order, cancel_order"
    )
  end

  it 'hides an empty line in Arabic too, label included' do
    text = described_class.note_text(summary.merge('intent' => nil, 'ids' => []), locale: 'ar-EG')
    expect(text).to eq("ملخص المحادثة\nاللغة: en\nما جرّبه الذكاء الاصطناعي: find_order, cancel_order")
  end

  it 'falls back to English for a workspace language without labels' do
    expect(described_class.note_text(summary, locale: 'fr')).to start_with("Conversation Summary\nIntent: ")
  end
end
