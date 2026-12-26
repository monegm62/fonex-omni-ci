# frozen_string_literal: true

module Omni
  # What a company's Admin (account) or the installation owner (no account) does on the Email screen.
  class MailSettings
    class Refused < StandardError
      attr_reader :code, :status

      def initialize(code, message, status = :unprocessable_entity)
        super(message)
        @code = code
        @status = status
      end
    end

    TEXT_FIELDS = %i[host username sender_name sender_email].freeze
    HOST = /\A[a-z0-9._:-]{1,253}\z/i
    ADDRESS = /\A[^\s@<>,;:"()\[\]\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+\z/i
    # A stored password is never sent to another server, nor over weaker security, than it was typed for.
    DESTINATION = %w[host port security username].freeze
    TEST_PAUSE = 60
    TEST_TEXTS = {
      'en' => ['Test SMTP', 'SMTP server check success.'],
      'ar' => ['اختبار SMTP', 'تم التحقق من خادم SMTP بنجاح.']
    }.freeze

    def initialize(account:, actor:, request: nil)
      @account = account
      @actor = actor
      @request = request
    end

    def show
      row = record
      {
        enabled: row.enabled, host: row.host.to_s, port: row.port, security: row.security, username: row.username.to_s,
        password_set: row.encrypted_password.present?, sender_name: row.sender_name.to_s, sender_email: row.sender_email.to_s,
        failing: failing(row)
      }
    end

    # Locked: another Admin's new server must not meet the password typed for this one.
    def update!(params)
      row = record
      row.persisted? ? row.with_lock { save!(row, params) } : save!(row, params)
      show
    end

    # Only to the person who asks, and answers with why it failed.
    def test!
      row = record
      raise Refused.new('not_complete', 'Save the server first') unless row.persisted? && row.host.present? && row.sender_email.present?

      key = "omni:mail_test:#{@actor.id}"
      raise Refused.new('too_soon', 'Wait a minute before the next test', :too_many_requests) unless
        ::Redis::Alfred.set(key, 1, nx: true, ex: TEST_PAUSE)

      reason = send_test(row)
      audit!('tested', row, result: reason || 'ok')
      { ok: reason.nil?, reason: reason }.compact
    end

    private

    def save!(row, params)
      before = row.attributes
      assign!(row, params.to_h.symbolize_keys)
      changed = row.changes.keys
      return if changed.empty?

      validate!(row, before)
      # A changed server starts with a clean record.
      row.assign_attributes(failures: 0, failure_reason: nil, failed_at: nil, alert_log_id: nil)
      row.save!
      audit!('updated', row, changed: changed - %w[encrypted_password account_id],
                             password_changed: changed.include?('encrypted_password'))
    end

    def record
      Omni::MailSetting.find_or_initialize_by(account_id: @account&.id)
    end

    def assign!(row, params)
      TEXT_FIELDS.each do |field|
        next unless params.key?(field)

        row[field] = one_line!(params[field]).strip.presence
      end
      row.enabled = ActiveModel::Type::Boolean.new.cast(params[:enabled]) == true if params.key?(:enabled)
      row.port = Integer(params[:port].to_s, 10, exception: false) || 0 if params.key?(:port)
      row.security = params[:security].to_s if params.key?(:security)
      row.password = one_line!(params[:password]) if params[:password].present?
    end

    def one_line!(value)
      text = value.to_s
      raise Refused.new('invalid_text', 'Line breaks are not allowed') if text.match?(/[[:cntrl:]]/)

      text
    end

    def validate!(row, before)
      valid_fields!(row)
      protect_password!(row, before)
      invalid!('not_complete', 'Fill in the server and the sender address') if row.enabled && !(row.host && row.sender_email)
      invalid!('password_required', 'Enter the password') if row.username && row.encrypted_password.blank?
      public_host!(row.host) if row.host
    end

    def valid_fields!(row)
      invalid!('invalid_security', 'Select the security') unless Omni::MailSetting::SECURITIES.include?(row.security)
      invalid!('invalid_port', 'Select a mail port') unless Omni::MailSetting::PORTS.include?(row.port)
      invalid!('invalid_host', 'Enter a valid server name') if row.host && !row.host.match?(HOST)
      invalid!('invalid_sender', 'Enter a valid sender email address') if row.sender_email && !row.sender_email.match?(ADDRESS)
      invalid!('invalid_text', 'The text is too long') if [row.username, row.sender_name].compact.any? { |text| text.length > 255 }
    end

    def protect_password!(row, before)
      row.password = nil unless row.username
      return if row.encrypted_password.blank? || row.encrypted_password_changed?

      invalid!('password_required', 'Enter the password') if DESTINATION.any? { |field| before[field] != row[field] } && before['host']
    end

    def public_host!(host)
      SafeMailServer.resolve(host)
    rescue SafeMailServer::DisallowedAddressError
      invalid!('invalid_host', 'The address is not a public address')
    end

    def invalid!(code, message)
      raise Refused.new(code, message)
    end

    def send_test(row)
      locale = @account ? Omni::WorkspaceSetting.find_by(account_id: @account.id)&.default_locale : I18n.locale.to_s
      subject, text = TEST_TEXTS.fetch(locale.to_s, TEST_TEXTS['en'])
      name, address = Omni::MailServer.sender(row, @account)
      mail = Mail.new(to: @actor.email, subject: subject, body: text, charset: 'UTF-8')
      mail.from = ActionMailer::Base.email_address_with_name(address, name)
      Omni::MailServer.deliver(row, mail, open_timeout: 5, read_timeout: 8, limit: 20)
      nil
    rescue Omni::MailServer::DeliveryError => e
      e.reason
    end

    # The notice for the screen; the installation owner's bell reads it here too.
    def failing(row)
      return unless row.failures.positive?

      { reason: row.failure_reason, at: row.failed_at&.iso8601, alert_id: row.alert_log_id&.positive? ? row.alert_log_id : nil }.compact
    end

    def audit!(verb, row, metadata)
      action = @account ? "mail_server.#{verb}" : "installation.mail_server_#{verb}"
      Omni::AuditLog.record!(
        action: action, actor_user_id: @actor.id, account_id: @account&.id, target_type: 'Omni::MailSetting', target_id: row.id,
        metadata: metadata.merge(enabled: row.enabled, host: row.host, port: row.port, security: row.security), request: @request
      )
    end
  end
end
