# frozen_string_literal: true

ENV['DISABLE_BOOTSNAP_COMPILE_CACHE'] = '1'

require 'simplecov'

SimpleCov.start do
  root File.expand_path('..', __dir__)
  add_filter '/spec/'
  add_filter '/db/'
  add_filter '/config/'
  # The omni-core-load CI job runs only phase6_load_spec.rb, so its coverage
  # (~55%) must not trip the 80% gate that applies to the full suite.
  minimum_coverage 80 unless ENV['RUN_PHASE6_LOAD_SPEC'] == '1'
end

require File.expand_path('../../../spec/rails_helper', __dir__)
require 'openssl'

module OmniJwtTestHelper
  def self.rsa_key
    @rsa_key ||= OpenSSL::PKey::RSA.generate(2048)
  end

  def self.jwk
    @jwk ||= JWT::JWK.new(rsa_key, kid: 'test-kid-1')
  end

  def self.jwks_set
    JWT::JWK::Set.new({ 'keys' => [jwk.export] })
  end

  def self.build_token(claims = {}, opts = {})
    key = opts.fetch(:key, rsa_key)
    kid = opts.fetch(:kid, 'test-kid-1')
    now = Time.now.to_i
    defaults = {
      'iss' => 'http://localhost:8088/auth/realms/fonex-omni',
      'sub' => 'oidc-sub-demo-1',
      'azp' => 'omni-web',
      'aud' => 'omni-web',
      'email' => 'admin@demo.local',
      'email_verified' => true,
      'name' => 'Admin Demo',
      'omni_roles' => ['omni_admin'],
      'iat' => now,
      'nbf' => now - 5,
      'exp' => now + 600
    }
    JWT.encode(defaults.merge(claims), key, 'RS256', { kid: kid })
  end
end

RSpec.configure do |config|
  config.include OmniJwtTestHelper

  # Omni::Rbac.keycloak_ceiling?: the rule before 2026-12-25, which one switch brings back.
  config.around(:each, :keycloak_ceiling) do |example|
    ENV['OMNI_KEYCLOAK_ROLE_CEILING'] = 'true'
    example.run
  ensure
    ENV.delete('OMNI_KEYCLOAK_ROLE_CEILING')
  end

  config.before do
    Omni::JwtVerifier.reset_cache!
    # The campaign budget and sending slots live in Redis under keys that examples share.
    Redis::Alfred.with do |conn|
      %w[omni:budget:* omni:campaign:slot:* omni:campaign:ws:* omni:campaign:waiting*].each do |pattern|
        conn.keys(pattern).each { |key| conn.del(key) }
      end
    end
    allow(Omni::JwtVerifier).to receive(:jwks_set).and_return(OmniJwtTestHelper.jwks_set)
  end
end
