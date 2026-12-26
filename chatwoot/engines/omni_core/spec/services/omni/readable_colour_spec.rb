# frozen_string_literal: true

require 'rails_helper'

RSpec.describe Omni::ReadableColour do
  # The same colours as omni-web/tests/screen-colours.test.ts: the app and the server follow one rule.
  %w[#FFD54A #FFFFFF #7FDBFF #FF8A00 #808080 #1B2559 #000000].each do |colour|
    it "finds text that can be read on #{colour}, and a shade of it that can be read on paper" do
      expect(described_class.contrast(described_class.on(colour), colour)).to be >= 4.5
      expect(described_class.contrast(described_class.ink(colour), '#FFFFFF')).to be >= 4.5
    end
  end

  it 'leaves a dark colour as it is' do
    expect(described_class.on('#1B2559')).to eq('#FFFFFF')
    expect(described_class.ink('#1B2559')).to eq('#1B2559')
  end
end
