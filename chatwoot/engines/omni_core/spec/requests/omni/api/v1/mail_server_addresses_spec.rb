# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Security review finding 11: the mail hosts an Admin types must not lead into the network.
RSpec.describe 'Omni API v1 - mail server addresses', type: :request do
  let!(:workspace) { Account.create!(name: 'Mail Demo') }
  let(:headers) do
    token = OmniJwtTestHelper.build_token('sub' => 'sub-mail-admin', 'email' => 'admin@demo.local', 'omni_roles' => ['omni_admin'])
    { 'Authorization' => "Bearer #{token}" }
  end
  let(:channel_params) do
    { channel_kind: 'email', name: 'Mail', tag: 'mail_one', email: 'mail@demo.local',
      imap_address: 'imap.public.test', smtp_address: 'smtp.public.test' }
  end

  around do |example|
    previous = ENV.to_h.slice('OMNI_DEFAULT_WORKSPACE_ID', 'OMNI_MAIL_ALLOWED_INTERNAL_HOSTS')
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    ENV.delete('OMNI_MAIL_ALLOWED_INTERNAL_HOSTS')
    example.run
  ensure
    %w[OMNI_DEFAULT_WORKSPACE_ID OMNI_MAIL_ALLOWED_INTERNAL_HOSTS].each { |key| ENV[key] = previous[key] }
  end

  before do
    allow(Resolv).to receive(:getaddresses).and_call_original
    { 'imap.public.test' => ['93.184.216.34'], 'smtp.public.test' => ['2606:2800:220:1::1'],
      'mail.inside.test' => ['10.0.0.5'], 'mixed.inside.test' => ['93.184.216.34', 'fd00::5'],
      'gone.test' => [] }.each do |host, addresses|
      allow(Resolv).to receive(:getaddresses).with(host).and_return(addresses)
    end
  end

  def create_channel(extra)
    post '/api/omni/v1/channels', params: channel_params.merge(extra), headers: headers, as: :json
  end

  it 'saves a channel whose mail servers are public' do
    create_channel({})

    expect(response).to have_http_status(:created)
  end

  %w[127.0.0.1 10.1.2.3 192.168.1.1 169.254.169.254 100.64.0.1 ::1 fe80::1 ::ffff:10.0.0.1
     mail.inside.test mixed.inside.test gone.test].each do |host|
    it "refuses #{host} as an SMTP or IMAP host and saves nothing" do
      %i[smtp_address imap_address].each do |key|
        expect { create_channel(key => host) }.not_to change(Channel::Email, :count)
        expect(response).to have_http_status(:unprocessable_entity)
      end
    end
  end

  it 'refuses an internal host when an existing channel is changed' do
    create_channel({})
    id = response.parsed_body.dig('channel', 'id')

    patch "/api/omni/v1/channels/#{id}", params: { smtp_address: 'mail.inside.test' }, headers: headers, as: :json

    expect(response).to have_http_status(:unprocessable_entity)
    expect(Channel::Email.last.smtp_address).to eq('smtp.public.test')
  end

  it 'accepts an internal host that the installation lists' do
    ENV['OMNI_MAIL_ALLOWED_INTERNAL_HOSTS'] = 'Mail.Inside.test, 10.9.9.9'

    create_channel(smtp_address: 'mail.inside.test', imap_address: '10.9.9.9')

    expect(response).to have_http_status(:created)
  end

  it 'checks again when the connection is opened, because DNS can change' do
    allow(Socket).to receive(:tcp)
    allow(Resolv).to receive(:getaddresses).with('imap.public.test').and_return(['10.0.0.9'])

    expect { SafeMailServer::ImapClient.new('imap.public.test', port: 993, ssl: true) }
      .to raise_error(SafeMailServer::DisallowedAddressError)
    expect(Socket).not_to have_received(:tcp)
  end
end
