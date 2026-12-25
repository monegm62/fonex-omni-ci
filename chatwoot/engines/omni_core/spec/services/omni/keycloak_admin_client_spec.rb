# frozen_string_literal: true

require_relative '../../omni_invitation_helper'

RSpec.describe Omni::KeycloakAdminClient do
  include_context 'with invitations'

  let(:client) { described_class.new }

  it 'asks for one service token with the client secret, and finds only the exact address' do
    stub_request(:get, keycloak_users_url).with(query: { email: 'ann@demo.local', exact: true })
                                          .to_return(status: 200, body: [{ id: '1', email: 'joann@demo.local', emailVerified: true },
                                                                         { id: '2', email: 'Ann@demo.local', emailVerified: true }].to_json)

    2.times { expect(client.find_by_email('ann@demo.local')).to have_attributes(id: '2', email_verified: true) }

    token_request = a_request(:post, 'http://keycloak.test/auth/realms/fonex-omni/protocol/openid-connect/token')
                    .with(body: { grant_type: 'client_credentials', client_id: 'omni-backend', client_secret: 'kc-client-secret-demo' })
    expect(token_request).to have_been_made.once
    expect(a_request(:get, /users/).with(headers: { 'Authorization' => 'Bearer kc-service-token' })).to have_been_made.twice
  end

  it 'sends no character Keycloak refuses in a name' do
    stub_keycloak_create('ann@demo.local')

    client.create_account!(email: 'ann@demo.local', name: 'Ann <b>&(Demo)', password: 'x' * 8, email_verified: true)

    expect(a_request(:post, keycloak_users_url).with { |r| JSON.parse(r.body).values_at('firstName', 'lastName') == ['Ann', 'b Demo'] })
      .to have_been_made
  end

  it 'never puts the password or the secret into an error' do
    stub_request(:post, keycloak_users_url).to_return(status: 500, body: 'boom')
    expect { client.create_account!(email: 'a@demo.local', name: 'A', password: 'Leaky-Pass-1', email_verified: true) }
      .to raise_error(described_class::Error, 'Keycloak answered 500 to POST users')

    stub_request(:post, /openid-connect/).to_return(status: 401)
    expect { described_class.new.find_by_email('a@demo.local') }
      .to raise_error(described_class::Error, 'Keycloak answered 401 to POST token')
  end
end
