# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# The Messenger webhook accepts Meta's SHA-256 signature only.
RSpec.describe 'Messenger webhook signature', type: :request do
  let(:secret) { 'messenger-spec-secret' }
  let(:payload) do
    { object: 'page', entry: [{ id: 'p1', time: 1, messaging: [{ sender: { id: '42' }, recipient: { id: 'p1' }, timestamp: 1,
                                                                 message: { mid: 'm_1', text: 'hello' } }] }] }.to_json
  end

  around { |example| with_modified_env(FB_APP_SECRET: secret) { example.run } }

  before do
    InstallationConfig.where(name: 'FB_APP_SECRET').delete_all
    GlobalConfig.clear_cache
  end

  after { GlobalConfig.clear_cache }

  def post_signed(header, algorithm, prefix)
    signature = "#{prefix}=#{OpenSSL::HMAC.hexdigest(algorithm, secret, payload)}"
    post '/bot', params: payload, headers: { 'CONTENT_TYPE' => 'application/json', header => signature }
  end

  it 'accepts X-Hub-Signature-256' do
    post_signed('X-Hub-Signature-256', 'SHA256', 'sha256')

    expect(response).to have_http_status(:ok)
  end

  it 'rejects a request signed with SHA-1 only' do
    post_signed('X-Hub-Signature', 'SHA1', 'sha1')

    expect(response).to have_http_status(:bad_request)
  end
end
