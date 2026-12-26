# frozen_string_literal: true

require_relative '../omni_spec_helper'

# The mail gem refuses TLS and STARTTLS together, before it opens a connection.
RSpec.describe 'SMTP settings of config/initializers/mailer.rb' do
  let(:closed_port) { TCPServer.open('127.0.0.1', 0) { |server| server.addr[1] } }
  let(:email) { Mail.new(from: 'shop@example.test', to: 'agent@example.test', subject: 'Hi', body: 'Hi') }

  around do |example|
    mailer = Rails.application.config.action_mailer
    before = mailer.to_h
    example.run
  ensure
    before.each { |key, value| mailer[key] = value }
  end

  def settings_with(env)
    with_modified_env({ SMTP_ADDRESS: '127.0.0.1', SMTP_ENABLE_STARTTLS_AUTO: nil, SMTP_SSL: nil, SMTP_TLS: nil }.merge(env)) do
      load Rails.root.join('config/initializers/mailer.rb')
    end
    Rails.application.config.action_mailer.smtp_settings
  end

  %i[SMTP_TLS SMTP_SSL].each do |name|
    it "reaches a port 465 server with #{name}=true" do
      settings = settings_with(name => 'true', SMTP_PORT: closed_port.to_s)

      expect { Mail::SMTP.new(settings).deliver!(email) }.to raise_error(Errno::ECONNREFUSED)
    end
  end

  it 'keeps STARTTLS for the other ports' do
    expect(settings_with(SMTP_TLS: '', SMTP_PORT: '587')).to include(enable_starttls_auto: true)
  end
end
