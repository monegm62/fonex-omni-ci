# frozen_string_literal: true

require 'net/smtp'

module Omni
  # Which mail server a system e-mail goes through, and sending it there. The company's own server,
  # else the installation's, else the environment (nil here: Action Mailer's own settings).
  # A server that fails is never replaced by the next one: the job retries.
  module MailServer
    ALERT_AFTER = 3
    # Refusals of one recipient or one message say nothing about the server.
    UNCOUNTED = %w[recipient_refused message_refused].freeze

    class DeliveryError < StandardError
      attr_reader :reason

      def initialize(reason)
        @reason = reason
        super("mail server: #{reason}")
      end
    end

    # What Action Mailer calls for a message that goes through a saved server.
    class Delivery
      attr_reader :settings

      def initialize(settings)
        @settings = settings
      end

      def deliver!(mail)
        Omni::MailServer.deliver(settings[:server], mail)
      end
    end

    class << self
      # credential: the e-mail carries a link that opens an account (invitation, password). With a second
      # company on the installation such a link never passes through a company's own server: its Admin
      # could read it and take an account under someone else's e-mail (blueprint Q3).
      def for(account, credential: false)
        own = account && !(credential && ::Account.count > 1)
        rows = Omni::MailSetting.uncached { Omni::MailSetting.where(enabled: true, account_id: [own ? account.id : nil, nil].uniq).to_a }
        rows.find(&:account_id) || rows.first
      end

      # ApplicationMailer only sends when some server is there.
      def configured?(account)
        !self.for(account).nil?
      end

      # The From of a system e-mail: [name, address].
      def sender(server, account)
        name = server.account_id ? server.sender_name.presence || account&.name : account&.name || server.sender_name
        [name.to_s.squish, server.sender_email]
      end

      # limit: seconds for the whole send. read_timeout counts one answer, so a server that sends a byte
      # now and then would hold the job for ever.
      def deliver(server, mail, open_timeout: 10, read_timeout: 20, limit: 60)
        transmit(server, mail, limit) { session(server, open_timeout, read_timeout) }
        worked!(server)
      rescue DeliveryError => e
        failed!(server, e.reason) unless UNCOUNTED.include?(e.reason)
        raise
      end

      private

      def transmit(server, mail, limit)
        raise DeliveryError, 'port_not_allowed' unless Omni::MailSetting::PORTS.include?(server.port)

        envelope = envelope_of(mail)
        stage = :connect
        Timeout.timeout(limit) do
          yield.start(helo: server.sender_email.split('@').last) do |connection|
            authenticate(connection, server)
            stage = :sender
            connection.mailfrom(envelope.from)
            stage = :recipient
            connection.rcptto_list(envelope.to) do
              stage = :message
              connection.data(envelope.message)
              stage = :sent
            end
          end
        end
      rescue DeliveryError
        raise
      rescue StandardError => e
        # The server took the message and then broke the goodbye: sending again would deliver it twice.
        return if stage == :sent

        # Without the cause: a server's answer may repeat what was sent to it.
        raise DeliveryError.new(reason_of(e, stage, server.host)), cause: nil
      end

      # A mail nobody can receive says nothing about the server.
      def envelope_of(mail)
        Mail::SmtpEnvelope.new(mail)
      rescue ArgumentError
        raise DeliveryError.new('message_refused'), cause: nil
      end

      # The address that was checked is the one connected to (SafeMailServer::Connection).
      def session(server, open_timeout, read_timeout)
        smtp = Net::SMTP.new(server.host, server.port, tls: false, starttls: false).extend(SafeMailServer::Connection)
        smtp.enable_tls if server.security == 'tls'
        smtp.enable_starttls if server.security == 'starttls'
        smtp.open_timeout = open_timeout
        smtp.read_timeout = read_timeout
        smtp
      end

      def authenticate(connection, server)
        return if server.username.blank?

        type = connection.capable_auth_types.include?('LOGIN') ? :login : :plain
        connection.authenticate(server.username, server.password.to_s, type)
      end

      def reason_of(error, stage, host)
        case error
        when SafeMailServer::DisallowedAddressError then resolves?(host) ? 'address_not_allowed' : 'host_not_found'
        when SocketError then 'host_not_found'
        when Errno::ECONNREFUSED then 'connection_refused'
        when Timeout::Error, Errno::ETIMEDOUT then 'timeout'
        when OpenSSL::SSL::SSLError then error.message.match?(/certificate|hostname/) ? 'certificate' : 'tls'
        when Net::SMTPUnsupportedCommand then 'tls'
        when Net::SMTPAuthenticationError then 'auth'
        when Net::SMTPError then refusal_of(error, stage)
        else 'connection_failed'
        end
      end

      def refusal_of(error, stage)
        # "relay denied": the server wants a login for other people's addresses.
        return 'auth' if error.message.start_with?('530', '535') || error.message.match?(/\brelay/i)

        { sender: 'sender_refused', recipient: 'recipient_refused', message: 'message_refused' }.fetch(stage, 'connection_failed')
      end

      def resolves?(host)
        SsrfFilter::DEFAULT_RESOLVER.call(host.to_s).present?
      end

      def failed!(server, reason)
        row = Omni::MailSetting.where(id: server.id)
        row.update_all(['failures = failures + 1, failure_reason = ?, failed_at = ?', reason, Time.current])
        return unless row.where(alert_log_id: nil).where(failures: ALERT_AFTER..).update_all(alert_log_id: 0) == 1

        log = Omni::AuditLog.record!(action: 'mail_server.failed', account_id: server.account_id, target_type: 'Omni::MailSetting',
                                     target_id: server.id, metadata: { reason: reason, severity: 'warning' })
        row.update_all(alert_log_id: log.id)
      end

      def worked!(server)
        Omni::MailSetting.where(id: server.id).where(failures: 1..)
                         .update_all(failures: 0, failure_reason: nil, failed_at: nil, alert_log_id: nil)
      end
    end
  end
end
