# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::OidcConfig do
  describe '.validate!' do
    let(:valid_prod_env) do
      {
        'OMNI_OIDC_ISSUER' => 'https://auth.example.com/realms/fonex-omni',
        'OMNI_OIDC_JWKS_URL' => 'https://auth.example.com/realms/fonex-omni/protocol/openid-connect/certs',
        'OMNI_OIDC_CLIENT_ID' => 'omni-web'
      }
    end

    it 'does not raise in non-production environments even when env vars are unset' do
      expect { described_class.validate!(env: {}, production: false) }.not_to raise_error
    end

    it 'skips validation when SECRET_KEY_BASE_DUMMY is set for asset precompilation' do
      expect { described_class.validate!(env: { 'SECRET_KEY_BASE_DUMMY' => '1' }, production: true) }.not_to raise_error
    end

    it 'refuses to boot in production when required OIDC env vars are missing' do
      expect do
        described_class.validate!(env: {}, production: true)
      end.to raise_error(Omni::OidcConfig::ConfigurationError, /OMNI_OIDC_ISSUER.*OMNI_OIDC_JWKS_URL.*OMNI_OIDC_CLIENT_ID/)
    end

    it 'refuses to boot in production when issuer or JWKS URL points to localhost' do
      bad_env = valid_prod_env.merge('OMNI_OIDC_ISSUER' => 'http://localhost:8088/auth/realms/fonex-omni')
      expect do
        described_class.validate!(env: bad_env, production: true)
      end.to raise_error(Omni::OidcConfig::ConfigurationError, /localhost/i)
    end

    it 'passes in production when all OIDC env vars are configured with non-localhost URLs' do
      expect { described_class.validate!(env: valid_prod_env, production: true) }.not_to raise_error
      expect(described_class.issuer(env: valid_prod_env, production: true)).to eq(valid_prod_env['OMNI_OIDC_ISSUER'])
      expect(described_class.jwks_url(env: valid_prod_env, production: true)).to eq(valid_prod_env['OMNI_OIDC_JWKS_URL'])
      expect(described_class.client_id(env: valid_prod_env, production: true)).to eq('omni-web')
    end

    it 'raises ConfigurationError from getters in production if a setting is missing' do
      expect do
        described_class.issuer(env: {}, production: true)
      end.to raise_error(Omni::OidcConfig::ConfigurationError, /OMNI_OIDC_ISSUER/)
    end
  end
end
