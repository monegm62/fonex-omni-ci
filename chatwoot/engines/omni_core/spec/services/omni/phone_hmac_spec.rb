# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::PhoneHmac do
  describe '.for_phone' do
    it 'returns deterministic HMAC-SHA256 hex digest normalized for E.164 whitespace' do
      digest = described_class.for_phone('+201200000001')
      expect(digest).to match(/\A[0-9a-f]{64}\z/)
      expect(described_class.for_phone('+20 12 0000 0001')).to eq(digest)
      expect(described_class.for_phone('201200000001')).to eq(digest)
      expect(described_class.for_phone('+201200000002')).not_to eq(digest)
    end

    it 'derives a separate key instead of reusing the raw SecretBox signing key' do
      raw_hmac = OpenSSL::HMAC.hexdigest('SHA256', Omni::SecretBox.signing_key, '+201200000001')
      expect(described_class.for_phone('+201200000001')).not_to eq(raw_hmac)
    end

    it 'returns nil for blank values' do
      expect(described_class.for_phone(nil)).to be_nil
      expect(described_class.for_phone('   ')).to be_nil
    end
  end

  describe '.for_bsuid' do
    it 'uses a distinct namespace from phone HMAC' do
      bsuid = 'EG.123456789012345'
      expect(described_class.for_bsuid(bsuid)).to match(/\A[0-9a-f]{64}\z/)
      expect(described_class.for_bsuid(bsuid)).not_to eq(described_class.for_phone(bsuid))
      expect(described_class.for_bsuid("  #{bsuid}  ")).to eq(described_class.for_bsuid(bsuid))
      expect(described_class.for_bsuid('')).to be_nil
    end
  end

  describe '.mask' do
    it 'masks the middle digits while preserving prefix and last 4 digits' do
      masked = described_class.mask('+201200006173')
      expect(masked).to include('••••')
      expect(masked).to end_with('6173')
      expect(masked).not_to include('000061')
    end

    it 'masks short numbers without exposing the full value' do
      expect(described_class.mask('+1234')).to eq('••••')
      expect(described_class.mask('')).to be_nil
    end
  end

  describe '.last4' do
    it 'returns only the trailing 4 digits prefixed with an ellipsis' do
      expect(described_class.last4('+201200006173')).to eq('…6173')
      expect(described_class.last4('')).to be_nil
    end
  end
end
