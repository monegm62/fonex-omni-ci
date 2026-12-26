# frozen_string_literal: true

module Omni
  # What the installation owner does in the card "Backups and alerts". It only writes one row: the scripts on the server read
  # it, act, and answer in server_state (deploy/owner-requests.sh). The patterns are those of deploy/lib-owner.sh.
  class BackupChoices
    class Refused < StandardError
      attr_reader :code, :status

      def initialize(code, message, status = :unprocessable_entity)
        super(message)
        @code = code
        @status = status
      end
    end

    NAME = /[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?/
    FOLDER = %r{[A-Za-z0-9._][A-Za-z0-9._-]*(?:/[A-Za-z0-9._][A-Za-z0-9._-]*)*}
    FIELDS = {
      'folder' => { folder: %r{/#{FOLDER}} },
      'ssh' => { address: /#{NAME}(?::[0-9]{1,5})?/, user: /[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}/, folder: %r{/?#{FOLDER}} },
      's3' => { endpoint: %r{https?://#{NAME}(?::[0-9]{1,5})?}, bucket: /[a-z0-9][a-z0-9.-]{1,62}/, folder: /(?:#{FOLDER})?/,
                access_key: %r{[A-Za-z0-9][A-Za-z0-9._/+=-]{2,199}} }
    }.freeze
    MAX_EMAILS = 10
    # The scripts write at least every four minutes.
    SILENT_AFTER = 15.minutes
    EMAIL = /\A[A-Za-z0-9.!#%&*+=?^_{|}~][A-Za-z0-9.!#%&*+=?^_{|}~-]*@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\z/
    FINGERPRINT = %r{\ASHA256:[A-Za-z0-9+/=]{20,64}\z}

    def initialize(actor:, request: nil)
      @actor = actor
      @request = request
    end

    def show
      {
        place: row.place, settings: row.place_settings, secret_set: row.encrypted_place_secret.present?, place_test: row.place_test,
        host_key_confirmed: row.confirmed_host_key.present?, emails: row.alert_emails, alert_test: row.alert_test,
        password_chosen_at: row.recovery_chosen_at&.iso8601, mail_server: Omni::MailSetting.exists?(account_id: nil, enabled: true),
        server: row.server_state, server_silent: (row.server_seen_at || row.created_at) < SILENT_AFTER.ago
      }
    end

    # Saving also asks for a test. An empty place: only on this server.
    def place!(params)
      place = params[:place].to_s.presence
      refuse!('invalid_place', 'Select where the backups go') unless place.nil? || FIELDS.key?(place)
      settings = place ? settings_of(place, params) : {}
      row.with_lock do
        keep_or_change_secret!(place, settings, params[:secret].to_s)
        # Another server under a new address is a stranger until its fingerprint is confirmed.
        row.confirmed_host_key = nil if place != 'ssh' || row.place != 'ssh' || row.place_settings['address'] != settings['address']
        row.update!(place: place, place_settings: settings, place_test: row.place_test + 1)
      end
      audit!('place_updated', { place: place }.merge(settings.except('access_key')))
    end

    def test_place!
      refuse!('no_place', 'Select where the backups go') unless row.place
      row.with_lock { row.update!(place_test: row.place_test + 1) }
      audit!('place_tested', place: row.place)
    end

    # The owner confirms what the screen showed him, not what the server says now.
    def confirm_host_key!(fingerprint)
      address = row.place_settings['address'].to_s
      address = "#{address}:22" unless address.include?(':')
      refuse!('host_key_changed', 'The other server shows another fingerprint now', :conflict) unless
        row.place == 'ssh' && FINGERPRINT.match?(fingerprint.to_s) &&
        row.server_state['fingerprint'] == { 'host' => address, 'print' => fingerprint }

      row.with_lock { row.update!(confirmed_host_key: fingerprint, place_test: row.place_test + 1) }
      audit!('host_key_confirmed', address: address, fingerprint: fingerprint)
    end

    def emails!(list)
      emails = Array(list).map { |email| email.to_s.strip }.reject(&:empty?).uniq
      valid = emails.all? { |email| email.length <= 254 && EMAIL.match?(email) }
      refuse!('invalid_email', 'Please enter a valid email address') unless valid
      refuse!('too_many_emails', "At most #{MAX_EMAILS} addresses") if emails.size > MAX_EMAILS
      row.with_lock { row.update!(alert_emails: emails) }
      audit!('alert_emails_updated', count: emails.size)
    end

    def test_alert!
      refuse!('no_address', 'Enter an email address first') if row.alert_emails.empty?
      row.with_lock { row.update!(alert_test: row.alert_test + 1) }
      audit!('alert_tested', {})
    end

    # In memory only: it is in no job, no log and no column, and what is kept cannot open a backup.
    def password!(password, confirmation)
      text = Omni::RecoveryPassword.clean(password)
      problem = Omni::RecoveryPassword.problem(text)
      refuse!(problem, 'This password cannot be used') if problem
      refuse!('password_differs', 'The two passwords are not the same') unless text == Omni::RecoveryPassword.clean(confirmation)

      # One at a time: each takes 128 MB for two seconds.
      row.with_lock do
        now = Time.current
        sealed = Omni::SecretBox.encrypt_json(Omni::RecoveryPassword.lock(text, at: now))
        proved = Omni::RecoveryPassword.opens?(text, Omni::SecretBox.decrypt_json(sealed))
        refuse!('password_not_proved', 'The password was not saved. Try again.', :internal_server_error) unless proved
        row.update!(encrypted_recovery: sealed, recovery_chosen_at: now)
      end
      audit!('recovery_password_changed', {})
    end

    private

    def row
      @row ||= Omni::BackupSetting.current
    end

    def settings_of(place, params)
      FIELDS.fetch(place).to_h do |field, pattern|
        value = params[field].to_s.strip
        value = "https://#{value}" if field == :endpoint && value.exclude?('://')
        value = value.chomp('/') if %i[folder endpoint].include?(field)
        dots = field == :folder && value.split('/').intersect?(%w[. ..])
        refuse!("invalid_#{field}", 'Check this field') if dots || value.length > 255 || !/\A#{pattern}\z/.match?(value)
        [field.to_s, value]
      end
    end

    # A stored secret never goes to another storage than the one it was typed for.
    def keep_or_change_secret!(place, settings, secret)
      return row.encrypted_place_secret = nil if place != 's3'

      if secret.present?
        refuse!('invalid_secret', 'Check this field') if secret.length > 500 || secret.match?(/[[:cntrl:]]/)
        return row.encrypted_place_secret = Omni::SecretBox.encrypt_string(secret)
      end
      same = row.place == 's3' && %w[endpoint access_key].all? { |field| row.place_settings[field] == settings[field] }
      refuse!('secret_required', 'Enter the secret') unless same && row.encrypted_place_secret.present?
    end

    def refuse!(code, message, status = :unprocessable_entity)
      raise Refused.new(code, message, status)
    end

    def audit!(verb, metadata)
      Omni::AuditLog.record!(action: "installation.backup_#{verb}", actor_user_id: @actor.id, target_type: 'Omni::BackupSetting',
                             target_id: row.id, metadata: metadata, request: @request)
      show
    end
  end
end
