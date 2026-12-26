# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../omni_smtp_server'

RSpec.describe Omni::MailServer do
  let!(:company) { Account.create!(name: 'Acme Mail Demo') }
  let!(:other) { Account.create!(name: 'Beta Mail Demo') }
  let(:admin) { create(:user, email: 'admin@acme.example.com', name: 'Admin Demo') }
  let(:other_admin) { create(:user, email: 'admin@beta.example.com', name: 'Other Demo') }
  let(:servers) { [] }

  around do |example|
    with_modified_env(SMTP_ADDRESS: nil, OMNI_MAIL_ALLOWED_INTERNAL_HOSTS: '127.0.0.1', FRONTEND_URL: 'https://omni.demo.test') do
      # Only the servers of this file may be reached: a mail without one must not leave the test.
      before = ApplicationMailer.delivery_method
      ApplicationMailer.delivery_method = :test
      ActionMailer::Base.deliveries.clear
      example.run
    ensure
      ApplicationMailer.delivery_method = before
    end
  end

  before do
    AccountUser.create!(account: company, user: admin, role: :administrator)
    AccountUser.create!(account: other, user: other_admin, role: :administrator)
  end

  after { servers.each(&:close) }

  def smtp(**)
    OmniSmtpServer.new(**).tap do |server|
      servers << server
      stub_const('Omni::MailSetting::PORTS', servers.map(&:port))
    end
  end

  def setting(account, server, **attrs)
    Omni::MailSetting.create!({ account: account, enabled: true, host: '127.0.0.1', port: server.port, security: 'none',
                                username: 'mailer', password: 'mail-secret-1', sender_email: 'no-reply@acme.example.com' }.merge(attrs))
  end

  def notice(account)
    AdministratorNotifications::AccountNotificationMailer.with(account: account).contact_import_failed.deliver_now
  end

  it "uses the company's own server, with its password, sender name and address" do
    own = smtp
    installation = smtp
    setting(company, own, sender_name: 'Acme Support')
    setting(nil, installation, sender_email: 'hello@fonex.example.com')

    notice(company)

    expect(installation.mails).to be_empty
    mail = own.mails.sole
    expect(mail.login).to eq(%w[mailer mail-secret-1])
    expect(mail.from).to eq('no-reply@acme.example.com')
    expect(mail.to).to eq([admin.email])
    expect(mail.message['From'].to_s).to eq('Acme Support <no-reply@acme.example.com>')
  end

  it "sends another company through the installation's server, under that company's name" do
    installation = smtp
    setting(company, smtp)
    setting(nil, installation, sender_email: 'hello@fonex.example.com', sender_name: 'Fonex')

    notice(other)

    expect(installation.mails.sole.message['From'].to_s).to eq('Beta Mail Demo <hello@fonex.example.com>')
  end

  it 'leaves the environment in charge when no saved server is on' do
    off = smtp
    setting(company, off, enabled: false)

    with_modified_env(SMTP_ADDRESS: 'smtp.example.com') { notice(company) }

    expect(off.mails).to be_empty
    expect(ActionMailer::Base.deliveries.size).to eq(1)
  end

  it "sends through the company's server when the environment has none, also agent and team notices" do
    own = smtp
    setting(company, own)
    conversation = create(:conversation, account: company)
    team = create(:team, account: company)
    create(:team_member, team: team, user: admin)

    AgentNotifications::ConversationNotificationsMailer.with(account: company)
                                                       .conversation_assignment(conversation, admin, nil).deliver_now
    TeamNotifications::AutomationNotificationMailer.conversation_creation(conversation, team, 'Look').deliver_now
    ConversationReplyMailer.with(account: company).conversation_transcript(conversation, 'visitor@example.com').deliver_now

    expect(own.mails.map(&:to)).to eq([[admin.email], [admin.email], ['visitor@example.com']])
  end

  it "keeps an e-mail channel's conversation on the channel's own server" do
    own = smtp
    setting(company, own)
    channel = create(:channel_email, account: company, smtp_enabled: true, smtp_address: 'smtp.example.com', smtp_port: 587)
    conversation = create(:conversation, account: company, inbox: channel.inbox)
    message = create(:message, account: company, inbox: channel.inbox, conversation: conversation, message_type: :outgoing)

    mail = ConversationReplyMailer.with(account: company).email_reply(message).message

    expect(mail.delivery_method).to be_a(Mail::SMTP)
    expect(mail.delivery_method.settings[:address]).to eq('smtp.example.com')
  end

  it 'sends nothing for a suspended or closed company' do
    own = smtp
    setting(company, own)
    company.update!(status: :suspended)

    notice(company)

    expect(own.mails).to be_empty
    expect(ActionMailer::Base.deliveries).to be_empty
  end

  it 'never switches to another server, and tells the Admins once after repeated failures' do
    refusing = smtp(refuse: :auth)
    installation = smtp
    row = setting(company, refusing)
    setting(nil, installation)

    4.times { expect { notice(company) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: auth') }

    expect(installation.mails).to be_empty
    alerts = Omni::AuditLog.alerts.where(account_id: company.id, action: 'mail_server.failed')
    expect(alerts.map(&:metadata)).to eq([{ 'reason' => 'auth', 'severity' => 'warning' }])
    expect(row.reload).to have_attributes(failures: 4, failure_reason: 'auth', alert_log_id: alerts.sole.id)
  end

  it 'starts again after a send that worked' do
    server = smtp
    row = setting(company, server)
    row.update!(failures: 5, failure_reason: 'timeout', alert_log_id: 7)

    notice(company)

    expect(row.reload).to have_attributes(failures: 0, failure_reason: nil, alert_log_id: nil)
  end

  it "records a failure of the installation's server for the owner" do
    setting(nil, smtp(refuse: :sender))

    expect { notice(company) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: sender_refused')
    2.times { expect { notice(company) }.to raise_error(Omni::MailServer::DeliveryError) }

    expect(Omni::AuditLog.where(account_id: nil, action: 'mail_server.failed').count).to eq(1)
  end

  it 'gives up on a server that keeps talking without an end' do
    row = setting(company, smtp(drip: true))
    mail = Mail.new(from: 'no-reply@acme.example.com', to: 'admin@acme.example.com', subject: 'Hi', body: 'Hi')
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)

    expect { described_class.deliver(row, mail, limit: 1) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: timeout')

    expect(Process.clock_gettime(Process::CLOCK_MONOTONIC) - started).to be < 5
  end

  it 'counts a message as sent when the server took it and then hung up' do
    server = smtp(rude: true)
    row = setting(company, server)

    expect { notice(company) }.not_to raise_error

    expect(server.mails.size).to eq(1)
    expect(row.reload.failures).to eq(0)
  end

  it 'does not blame the server for a mail without a recipient' do
    row = setting(company, smtp)
    mail = Mail.new(from: 'no-reply@acme.example.com', subject: 'Hi', body: 'Hi')

    expect { described_class.deliver(row, mail) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: message_refused')

    expect(row.reload.failures).to eq(0)
  end

  it 'counts a server that will not send to other addresses as a failure of the login' do
    row = setting(company, smtp(refuse: :relay))

    expect { notice(company) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: auth')

    expect(row.reload.failures).to eq(1)
  end

  it 'refuses a self-signed certificate' do
    setting(company, smtp(tls: true), security: 'tls')

    expect { notice(company) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: certificate')
  end

  it 'connects only to public addresses and mail ports' do
    server = smtp
    setting(company, server)

    with_modified_env(OMNI_MAIL_ALLOWED_INTERNAL_HOSTS: nil) do
      expect { notice(company) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: address_not_allowed')
    end
    stub_const('Omni::MailSetting::PORTS', [25])
    expect { notice(company) }.to raise_error(Omni::MailServer::DeliveryError, 'mail server: port_not_allowed')
    expect(server.mails).to be_empty
  end

  describe 'e-mails whose link opens an account' do
    it "uses the company's server while it is the only company" do
      own = smtp
      row = setting(company, own)
      allow(Account).to receive(:count).and_return(1)

      expect(described_class.for(company, credential: true)).to eq(row)
    end

    it "keeps them away from a company's server once there is a second company" do
      own = smtp
      installation = smtp
      setting(company, own)
      theirs = setting(nil, installation)

      expect(described_class.for(company, credential: true)).to eq(theirs)
      Current.account = company
      admin.send_reset_password_instructions
      perform_enqueued_jobs
      expect(own.mails).to be_empty
    end
  end
end
