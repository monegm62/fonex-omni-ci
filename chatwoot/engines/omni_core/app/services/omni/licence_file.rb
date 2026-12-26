# frozen_string_literal: true

module Omni
  # The licence as text: FXL1.<key name>.<payload>.<signature>, the last two in base64url. The Ed25519
  # signature is over everything before it, exactly as written. tools/licence-issuer writes these.
  class LicenceFile
    VERSION = 'FXL1'
    KEYS_DIR = Omni::Engine.root.join('config/licence_keys')
    KEY_NAME = /\A[a-z0-9-]{1,40}\z/
    MAX_BYTES = 8_192
    LIMITS = %w[companies users channels].freeze

    class Invalid < StandardError
      MESSAGES = {
        'missing' => 'The license is missing.',
        'invalid' => 'The license file is not valid.',
        'older' => 'This license is older than the current one.',
        'other_installation' => 'This license is for another installation.',
        'ended' => 'This license has expired.'
      }.freeze

      attr_reader :code

      def initialize(code)
        @code = code
        super(MESSAGES.fetch(code))
      end
    end

    attr_reader :customer, :plan_name, :ends_on, :grace_days, :issued_at, :limits

    # Raises Invalid unless one of our keys signed it for this installation.
    def self.read(text, installation_id)
      # Mail programs break long lines.
      text = text.to_s.gsub(/\s+/, '')
      raise Invalid, 'missing' if text.empty?
      raise Invalid, 'invalid' if text.bytesize > MAX_BYTES

      file = new(payload_of(text))
      raise Invalid, 'other_installation' unless file.installation_id == installation_id

      file
    rescue ArgumentError, KeyError, TypeError, JSON::ParserError, SystemCallError
      raise Invalid, 'invalid'
    end

    def self.payload_of(text)
      version, key_name, payload, signature, *rest = text.split('.', -1)
      raise ArgumentError unless version == VERSION && rest.empty? && signed?(key_name, "#{version}.#{key_name}.#{payload}", signature)

      JSON.parse(Base64.urlsafe_decode64(payload))
    end

    def self.signed?(key_name, data, signature)
      path = KEYS_DIR.join("#{key_name}.pub")
      return false unless KEY_NAME.match?(key_name) && path.file?

      OpenSSL::PKey.read(path.read).verify(nil, Base64.urlsafe_decode64(signature.to_s), data)
    rescue OpenSSL::PKey::PKeyError
      false
    end
    private_class_method :payload_of, :signed?

    def initialize(payload)
      @payload = payload
      @customer = payload.fetch('customer').to_str
      @plan_name = payload.fetch('plan_name').to_str
      @ends_on = Date.iso8601(payload.fetch('ends_on'))
      @issued_at = Time.iso8601(payload.fetch('issued_at'))
      @grace_days = whole(payload.fetch('grace_days'), 0)
      @limits = LIMITS.index_with { |name| payload.fetch(name)&.then { |value| whole(value, 1) } }
    rescue NoMethodError
      raise ArgumentError
    end

    def installation_id = @payload.fetch('installation_id')

    # Valid to the end of its last day.
    def ends_at = ends_on.in_time_zone(Omni::WorkingHours.default_timezone).end_of_day

    private

    def whole(value, least)
      raise ArgumentError unless value.is_a?(Integer) && value >= least

      value
    end
  end
end
