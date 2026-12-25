# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::PersonalDataMask do
  def mask(personal:, cards:)
    described_class.new(Omni::WorkspaceSetting.new(mask_personal_data_enabled: personal, mask_card_numbers_enabled: cards))
  end

  it 'masks addresses, numbers and cards however they are written' do
    all = mask(personal: true, cards: true)
    {
      'Mail mona.demo+1@mail.example.test now' => 'Mail [email] now',
      'Call 010 0000 0000 or +1 (555) 010-0001' => 'Call [number] or [number]',
      "٠١٠٠٠٠٠٠٠٠٠ و +20\u00A01000000000" => '[number] و [number]',
      '4111-1111-1111-1111' => '[number]',
      'Order 1234567 on 2026-12-25 10:30, 2 x 150.00' => 'Order 1234567 on 2026-12-25 10:30, 2 x 150.00'
    }.each { |text, masked| expect(all.text(text)).to eq(masked) }
    expect(all.value(4_111_111_111_111_111)).to eq('••••')
    expect(all.value(['a@example.test', 5])).to eq(['[email]', 5])
    expect([all.phone('+15550100001'), all.email('a@example.test'), all.phone(nil)]).to eq(['••••01', '••••', nil])
  end

  it 'masks only cards while just that switch is On, also between other numbers' do
    cards = mask(personal: false, cards: true)
    expect(cards.text('Order 12345678 4111 1111 1111 1111 call 01000000000')).to eq('Order 12345678 [card] call 01000000000')
    expect(cards.text('4111111111111111')).to eq('[card]')
    expect(cards.phone('+15550100001')).to eq('+15550100001')
  end

  it 'changes nothing while both are Off, and stays fast on a hostile text' do
    expect(mask(personal: false, cards: false).text('a@example.test 4111111111111111')).to eq('a@example.test 4111111111111111')
    hostile = ('1 ' * 10_000) + ('a' * 20_000) + ('@' * 5_000)
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    mask(personal: true, cards: true).text(hostile)
    mask(personal: false, cards: true).text(hostile)
    expect(Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).to be < 1.0
  end
end
