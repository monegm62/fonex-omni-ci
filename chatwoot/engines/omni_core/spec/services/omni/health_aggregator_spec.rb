# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::HealthAggregator do
  it 'uses Omni::OidcConfig.issuer for Keycloak discovery probe instead of a hardcoded localhost default' do
    allow(Omni::OidcConfig).to receive(:issuer).and_return('https://auth.example.com/realms/fonex-omni')
    aggregator = described_class.new
    probed_urls = []
    allow(aggregator).to receive(:probe_http) do |url, **_opts|
      probed_urls << url
      { name: 'mock', status: 'ok', version: '0.1.0' }
    end

    result = aggregator.call(detailed: true)

    expect(probed_urls).to include('https://auth.example.com/realms/fonex-omni/.well-known/openid-configuration')
    expect(result.dig(:dependencies, :keycloak, :status)).to eq('ok')
  end
end
