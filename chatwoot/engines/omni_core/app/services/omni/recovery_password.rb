# frozen_string_literal: true

module Omni
  # The recovery password becomes a pair: the public half locks backups, only the password opens them
  # (docs/backup-screen-design.md). deploy/backup-box.py does the same on a new server.
  module RecoveryPassword
    MIN_LENGTH = 12
    MAX_LENGTH = 200
    COST = { N: 2**17, r: 8, p: 4 }.freeze

    class << self
      # Spaces around it come from copying. One letter can be written in two ways: both count as the same.
      def clean(password)
        password.to_s.unicode_normalize(:nfc).gsub(/\A +| +\z/, '')
      end

      def problem(text)
        return 'password_short' if text.length < MIN_LENGTH

        'password_invalid' if text.length > MAX_LENGTH || text.match?(/[[:cntrl:]]/)
      end

      # What the server keeps, to be stored encrypted. The private half is gone when this returns.
      def lock(password, salt: SecureRandom.bytes(32), at: Time.current)
        bytes = OpenSSL::KDF.scrypt(clean(password), salt: salt, length: 64, **COST)
        public_half = OpenSSL::PKey.new_raw_private_key('X25519', bytes[0, 32]).raw_public_key
        { salt: [salt].pack('m0'), public: [public_half].pack('m0'), seal: [bytes[32, 32]].pack('m0'),
          n: COST[:N], r: COST[:r], p: COST[:p], chosen_at: at.utc.iso8601 }
      end

      # The nightly check opens backups with the server's own file. So this is proved once, when the password is chosen:
      # what was stored locks a box, and the typed password opens it.
      def opens?(password, kept)
        bytes = OpenSSL::KDF.scrypt(clean(password), salt: kept['salt'].unpack1('m0'), length: 64, N: kept['n'], r: kept['r'], p: kept['p'])
        one_time = OpenSSL::PKey.generate_key('X25519')
        locked = one_time.derive(OpenSSL::PKey.new_raw_public_key('X25519', kept['public'].unpack1('m0')))
        opened = OpenSSL::PKey.new_raw_private_key('X25519', bytes[0, 32])
                              .derive(OpenSSL::PKey.new_raw_public_key('X25519', one_time.raw_public_key))
        locked == opened && bytes[32, 32] == kept['seal'].unpack1('m0')
      end
    end
  end
end
