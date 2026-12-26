# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::JwtVerifier do
  let(:verifier) do
    described_class.new(
      issuer: 'http://localhost:8088/auth/realms/fonex-omni',
      jwks_url: 'http://keycloak.test/certs',
      client_id: 'omni-web',
      jwks_loader: ->(_force) { OmniJwtTestHelper.jwks_set }
    )
  end

  it 'verifies a valid RS256 token and normalizes admin claims' do
    token = OmniJwtTestHelper.build_token('omni_roles' => %w[omni_agent omni_admin])
    claims = verifier.verify(token)

    expect(claims[:subject]).to eq('oidc-sub-demo-1')
    expect(claims[:email]).to eq('admin@demo.local')
    expect(claims[:email_verified]).to be(true)
    expect(claims[:name]).to eq('Admin Demo')
    expect(claims[:role]).to eq('admin')
  end

  it 'extracts supervisor role from realm_access.roles when omni_roles is absent' do
    token = OmniJwtTestHelper.build_token(
      'omni_roles' => [],
      'realm_access' => { 'roles' => ['omni_supervisor'] },
      'name' => nil,
      'given_name' => 'Sam',
      'family_name' => 'Demo'
    )
    claims = verifier.verify(token)

    expect(claims[:role]).to eq('supervisor')
    expect(claims[:name]).to eq('Sam Demo')
  end

  it 'returns nil role when no recognized omni_* role is present' do
    token = OmniJwtTestHelper.build_token('omni_roles' => [], 'realm_access' => { 'roles' => ['other'] })
    expect(verifier.verify(token)[:role]).to be_nil
  end

  it 'marks email_verified false when claim is absent or not boolean true' do
    unverified_token = OmniJwtTestHelper.build_token('email_verified' => false)
    string_token = OmniJwtTestHelper.build_token('email_verified' => 'true')
    expect(verifier.verify(unverified_token)[:email_verified]).to be(false)
    expect(verifier.verify(string_token)[:email_verified]).to be(false)
  end

  it 'rejects expired tokens' do
    token = OmniJwtTestHelper.build_token('exp' => Time.now.to_i - 60)
    expect { verifier.verify(token) }.to raise_error(Omni::JwtVerifier::VerificationError, /expired/i)
  end

  it 'rejects tokens with mismatched issuer' do
    token = OmniJwtTestHelper.build_token('iss' => 'https://untrusted.example/realm')
    expect { verifier.verify(token) }.to raise_error(Omni::JwtVerifier::VerificationError)
  end

  it 'rejects tokens with mismatched client/audience' do
    token = OmniJwtTestHelper.build_token('azp' => 'other-client', 'aud' => 'other-client')
    expect { verifier.verify(token) }.to raise_error(Omni::JwtVerifier::VerificationError, /mismatch/i)
  end

  it 'rejects missing email or sub claims' do
    token = OmniJwtTestHelper.build_token('email' => '')
    expect { verifier.verify(token) }.to raise_error(Omni::JwtVerifier::VerificationError, /email/i)
  end

  it 'refreshes JWKS once on key rotation' do
    rotated_key = OpenSSL::PKey::RSA.generate(2048)
    rotated_jwk = JWT::JWK.new(rotated_key, kid: 'rotated-kid-2')
    calls = 0
    rotating_verifier = described_class.new(
      issuer: 'http://localhost:8088/auth/realms/fonex-omni',
      jwks_url: 'http://keycloak.test/certs',
      client_id: 'omni-web',
      jwks_loader: lambda do |force|
        calls += 1
        force ? JWT::JWK::Set.new({ 'keys' => [rotated_jwk.export] }) : OmniJwtTestHelper.jwks_set
      end
    )

    token = OmniJwtTestHelper.build_token({}, key: rotated_key, kid: 'rotated-kid-2')
    claims = rotating_verifier.verify(token)

    expect(calls).to eq(2)
    expect(claims[:email]).to eq('admin@demo.local')
  end

  describe 'JWKS refresh on bad tokens (old-phases review 3)' do
    let(:forced) { [] }
    let(:counting_verifier) do
      described_class.new(
        issuer: 'http://localhost:8088/auth/realms/fonex-omni',
        jwks_url: 'http://keycloak.test/certs',
        client_id: 'omni-web',
        jwks_loader: lambda do |force|
          forced << force
          OmniJwtTestHelper.jwks_set
        end
      )
    end

    it 'never refetches the keys for a forged signature under a known kid' do
      forged = OmniJwtTestHelper.build_token({}, key: OpenSSL::PKey::RSA.generate(2048), kid: 'test-kid-1')

      3.times do
        expect { counting_verifier.verify(forged) }.to raise_error(Omni::JwtVerifier::VerificationError)
      end
      expect(forced).not_to include(true)
    end

    it 'never refetches the keys for a token that is not a JWT at all' do
      expect { counting_verifier.verify('garbage.token.value') }.to raise_error(Omni::JwtVerifier::VerificationError)
      expect(forced).not_to include(true)
    end

    it 'refetches for an unknown kid at most once per interval across requests' do
      stranger = OpenSSL::PKey::RSA.generate(2048)
      unknown = OmniJwtTestHelper.build_token({}, key: stranger, kid: 'random-kid-1')

      5.times do
        expect { counting_verifier.verify(unknown) }.to raise_error(Omni::JwtVerifier::VerificationError)
      end
      expect(forced.count(true)).to eq(1)

      travel(described_class::FORCED_REFRESH_INTERVAL + 1.second) do
        expect { counting_verifier.verify(unknown) }.to raise_error(Omni::JwtVerifier::VerificationError)
      end
      expect(forced.count(true)).to eq(2)
    end
  end

  # Review 2026-12-26, B18.
  describe 'while Keycloak does not answer' do
    let(:url) { 'http://keycloak.test/certs' }
    let(:live_verifier) do
      described_class.new(issuer: 'http://localhost:8088/auth/realms/fonex-omni', jwks_url: url, client_id: 'omni-web')
    end
    let(:keys) { { 'keys' => [OmniJwtTestHelper.jwk.export] }.to_json }

    before { allow(described_class).to receive(:jwks_set).and_call_original }

    def token(**)
      OmniJwtTestHelper.build_token({ 'exp' => 1.hour.from_now.to_i }, **)
    end

    it 'keeps the last keys, and asks again at most every 30 seconds' do
      good = token
      stub_request(:get, url).to_return(body: keys)
      expect(live_verifier.verify(good)[:email]).to eq('admin@demo.local')

      down = stub_request(:get, url).to_timeout
      travel(described_class::DEFAULT_CACHE_TTL + 1.second) do
        3.times { expect(live_verifier.verify(good)[:email]).to eq('admin@demo.local') }
        expect(down).to have_been_requested.times(2) # the first good one and one failure
      end
      travel(described_class::DEFAULT_CACHE_TTL + 40.seconds) do
        stub_request(:get, url).to_return(body: { 'keys' => [] }.to_json)
        # Keycloak is back, without that key: it is refused.
        expect { live_verifier.verify(good) }.to raise_error(Omni::JwtVerifier::VerificationError)
      end
    end

    it 'still refuses an expired token, an unknown key, and everybody when it never had the keys' do
      stub_request(:get, url).to_timeout
      expect { live_verifier.verify(token) }.to raise_error(Omni::JwtVerifier::VerificationError)

      stub_request(:get, url).to_return(body: keys)
      good = token
      live_verifier.verify(good)
      stub_request(:get, url).to_timeout
      travel(2.hours) { expect { live_verifier.verify(good) }.to raise_error(Omni::JwtVerifier::VerificationError, /expired/i) }
      stranger = token(key: OpenSSL::PKey::RSA.generate(2048), kid: 'stranger')
      expect { live_verifier.verify(stranger) }.to raise_error(Omni::JwtVerifier::VerificationError)
    end

    it 'uses the last keys for 12 hours at most' do
      stub_request(:get, url).to_return(body: keys)
      good = OmniJwtTestHelper.build_token('exp' => 1.day.from_now.to_i)
      live_verifier.verify(good)
      stub_request(:get, url).to_timeout

      travel(11.hours) { expect(live_verifier.verify(good)[:email]).to eq('admin@demo.local') }
      travel(12.hours + 1.minute) do
        2.times { expect { live_verifier.verify(good) }.to raise_error(Omni::JwtVerifier::VerificationError, /JWKS/) }
      end
    end

    it 'lets one thread ask while the others go on' do
      stub_request(:get, url).to_return(body: keys)
      live_verifier.verify(token)
      asked = Queue.new
      go_on = Queue.new
      stub_request(:get, url).to_return do
        asked << true
        go_on.pop
        { body: keys }
      end
      travel(described_class::DEFAULT_CACHE_TTL + 1.second) do
        slow = Thread.new { described_class.jwks_set(jwks_url: url) }
        asked.pop
        keys_now = Timeout.timeout(5) { described_class.jwks_set(jwks_url: url) }
        expect(keys_now.map { |key| key[:kid] }).to eq(['test-kid-1'])
        go_on << true
        slow.join
      end
    end
  end
end
