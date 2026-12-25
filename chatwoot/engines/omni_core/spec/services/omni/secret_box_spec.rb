# frozen_string_literal: true

require 'tempfile'
require_relative '../../omni_spec_helper'

RSpec.describe Omni::SecretBox do
  it 'encrypts and decrypts JSON payloads with AES-256-GCM and rejects tampering' do
    encrypted = described_class.encrypt_json({ 'api_key' => 'secret-token-1234', 'app_secret' => 'top-secret' })
    expect(encrypted).to start_with('v1:')
    expect(encrypted).not_to include('secret-token-1234')

    decrypted = described_class.decrypt_json(encrypted)
    expect(decrypted).to eq({ 'api_key' => 'secret-token-1234', 'app_secret' => 'top-secret' })

    tampered = "#{encrypted[0...-4]}AAAA"
    expect { described_class.decrypt_json(tampered) }.to raise_error(Omni::SecretBox::DecryptionError)
  end

  # Produced by omni-flows (Node, AES-256-GCM, key = SHA-256("vector-key-1"), nonce 12 x 0x02) and
  # checked there too (omni-flows/tests/secret-box.test.ts).
  it 'decrypts an envelope produced by the Node implementation' do
    vector = 'v1:AgICAgICAgICAgIC6hWDUb163IdH6QP44SOFMhKF3OVBh/2COLgdDW39iUnenbGU+Kads5Hk'
    previous = ENV.to_h.slice('OMNI_SECRETS_KEY', 'OMNI_SECRETS_KEY_FILE')
    ENV.delete('OMNI_SECRETS_KEY_FILE')
    ENV['OMNI_SECRETS_KEY'] = 'vector-key-1'
    expect(described_class.decrypt_json(vector)).to eq('api_key' => 'sk-node-5678')
  ensure
    ENV.delete('OMNI_SECRETS_KEY')
    ENV.update(previous)
  end

  it 'masks credential hashes without leaking raw secret values' do
    masked = described_class.mask({ 'api_key' => 'EAAG1234567890abcd', 'empty_key' => '' })
    expect(masked['api_key']).to eq({ configured: true, last4: 'abcd' })
    expect(masked['empty_key']).to eq({ configured: false, last4: nil })
  end

  it 'validates production encryption key presence and supports key file loading' do
    expect do
      described_class.validate!(env: {}, production: true)
    end.to raise_error(Omni::SecretBox::ConfigurationError, /OMNI_SECRETS_KEY/)

    expect { described_class.validate!(env: { 'SECRET_KEY_BASE_DUMMY' => '1' }, production: true) }.not_to raise_error

    Tempfile.create('omni-key') do |f|
      f.write('prod-key-material-32-bytes-minimum')
      f.flush
      expect { described_class.validate!(env: { 'OMNI_SECRETS_KEY_FILE' => f.path }, production: true) }.not_to raise_error
    end
  end
end
