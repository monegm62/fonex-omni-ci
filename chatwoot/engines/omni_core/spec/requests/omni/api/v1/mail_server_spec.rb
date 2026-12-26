# frozen_string_literal: true

require_relative '../../../../omni_owner_helper'
require_relative '../../../../omni_smtp_server'

RSpec.describe 'Omni API v1 — Email settings', type: :request do
  include_context 'with an installation owner'

  let(:url) { '/api/omni/v1/mail-server' }
  let(:server_attrs) { { enabled: true, host: 'smtp.example.com', port: 587, security: 'starttls', sender_email: 'a@example.com' } }
  let(:servers) { [] }

  around do |example|
    with_modified_env(OMNI_MAIL_ALLOWED_INTERNAL_HOSTS: '127.0.0.1') { example.run }
  end

  before do
    allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([IPAddr.new('93.184.216.34')])
    Redis::Alfred.with { |conn| conn.keys('omni:mail_test:*').each { |key| conn.del(key) } }
  end

  after { servers.each(&:close) }

  def smtp(**)
    OmniSmtpServer.new(**).tap do |server|
      servers << server
      stub_const('Omni::MailSetting::PORTS', Omni::MailSetting::PORTS + [server.port])
    end
  end

  def save(body, headers: admin_headers, to: url)
    put to, params: body, headers: headers, as: :json
    response.parsed_body
  end

  def send_test(headers: admin_headers, to: url)
    Redis::Alfred.with { |conn| conn.keys('omni:mail_test:*').each { |key| conn.del(key) } }
    post "#{to}/test", headers: headers, as: :json
    response.parsed_body
  end

  it 'stores the password encrypted and never sends it back' do
    body = save(server_attrs.merge(username: 'mailer', password: 'mail-secret-2'))

    expect(response).to have_http_status(:ok)
    expect(body['mail_server']).to include('password_set' => true, 'username' => 'mailer')
    get url, headers: admin_headers
    expect(response.body).not_to include('mail-secret-2')
    row = Omni::MailSetting.find_by!(account_id: workspace.id)
    expect(row.encrypted_password).not_to include('mail-secret-2')
    expect(row.password).to eq('mail-secret-2')
    log = Omni::AuditLog.where(account_id: workspace.id, action: 'mail_server.updated').sole
    expect(log.metadata).to include('password_changed' => true, 'host' => 'smtp.example.com')
    expect(log.metadata.to_json).not_to include('mail-secret-2')
  end

  it 'asks for the password again before it goes anywhere else' do
    save(server_attrs.merge(username: 'mailer', password: 'mail-secret-2'))

    expect(save({ sender_name: 'Acme' }).dig('mail_server', 'sender_name')).to eq('Acme')
    expect(save({ host: 'smtp.other.example.com' })['error']).to eq('password_required')
    expect(save({ security: 'none' })['error']).to eq('password_required')
    expect(save({ host: 'smtp.other.example.com', password: 'mail-secret-3' }).dig('mail_server', 'password_set')).to be(true)
    expect(save({ username: '' }).dig('mail_server', 'password_set')).to be(false)
  end

  it 'refuses what is not a mail server or a header' do
    { { port: 6379 } => 'invalid_port', { security: 'ssl3' } => 'invalid_security', { host: 'http://x/y' } => 'invalid_host',
      { sender_email: 'nobody' } => 'invalid_sender', { sender_name: "Acme\r\nBcc: x@example.com" } => 'invalid_text',
      { sender_email: "a@example.com\n" } => 'invalid_text', { host: '' } => 'not_complete' }.each do |change, code|
      expect(save(server_attrs.merge(change))['error']).to eq(code), change.inspect
      expect(response).to have_http_status(:unprocessable_entity)
    end
    expect(Omni::MailSetting.count).to eq(0)
  end

  it 'refuses a server inside the network' do
    allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([IPAddr.new('10.0.0.5')])

    expect(save(server_attrs)).to include('error' => 'invalid_host', 'message' => 'The address is not a public address')
  end

  it 'sends the test to the signed-in person only, once a minute' do
    server = smtp
    save(server_attrs.merge(host: '127.0.0.1', port: server.port, security: 'none', enabled: false))

    post "#{url}/test", params: { to: 'someone@example.com' }, headers: admin_headers, as: :json

    expect(response.parsed_body).to eq('ok' => true)
    expect(server.mails.sole.to).to eq(['inviter@demo.local'])
    post "#{url}/test", headers: admin_headers, as: :json
    expect(response).to have_http_status(:too_many_requests)
  end

  it 'names the reason of a failed test' do
    cases = { 'auth' => { server: smtp(refuse: :auth), username: 'u', password: 'p' },
              'sender_refused' => { server: smtp(refuse: :sender) },
              'certificate' => { server: smtp(tls: true), security: 'tls' }, 'tls' => { server: smtp, security: 'tls' } }
    cases.each do |reason, options|
      server = options.delete(:server)
      save(server_attrs.merge(host: '127.0.0.1', port: server.port, security: 'none', username: '').merge(options))
      expect(send_test).to eq('ok' => false, 'reason' => reason)
    end

    closed = TCPServer.new('127.0.0.1', 0)
    port = closed.addr[1]
    closed.close
    stub_const('Omni::MailSetting::PORTS', Omni::MailSetting::PORTS + [port])
    save(server_attrs.merge(host: '127.0.0.1', port: port, security: 'none', username: ''))
    expect(send_test['reason']).to eq('connection_refused')

    silent = smtp(silent: true)
    save(server_attrs.merge(host: '127.0.0.1', port: silent.port, security: 'none', username: ''))
    expect(send_test['reason']).to eq('timeout')

    save(server_attrs.merge(security: 'none'))
    allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([])
    expect(send_test['reason']).to eq('host_not_found')
  end

  describe "the installation's server" do
    let(:installation_mail) { '/api/omni/v1/installation/mail-server' }

    it "is the owner's alone, and keeps apart from every company's" do
      save(server_attrs, headers: owner_headers, to: installation_mail)

      expect(response).to have_http_status(:ok)
      expect(Omni::MailSetting.sole.account_id).to be_nil
      expect(Omni::AuditLog.where(account_id: nil, action: 'installation.mail_server_updated').count).to eq(1)
      get installation_mail, headers: admin_headers
      expect(response).to have_http_status(:forbidden)
      get url, headers: admin_headers
      expect(response.parsed_body.dig('mail_server', 'host')).to eq('')
    end

    it 'shows the owner that it is failing' do
      save(server_attrs, headers: owner_headers, to: installation_mail)
      Omni::MailSetting.sole.update!(failures: 3, failure_reason: 'timeout', failed_at: Time.current, alert_log_id: 42)

      get installation_mail, headers: owner_headers

      expect(response.parsed_body.dig('mail_server', 'failing')).to include('reason' => 'timeout', 'alert_id' => 42)
    end
  end

  describe 'inviting' do
    before { stub_no_keycloak_account('new.person@demo.local') }

    it "sends the invitation through the company's own server, and answers a failure at once" do
      server = smtp(refuse: :auth)
      admin_headers
      allow(Account).to receive(:count).and_return(1)
      save(server_attrs.merge(host: '127.0.0.1', port: server.port, security: 'none', username: 'u', password: 'p'))

      body = invite('new.person@demo.local')

      expect(body).to include('email_sent' => false)
      expect(body).not_to have_key('link')
      expect(server.logins).to eq([%w[u p]])
    end
  end
end
