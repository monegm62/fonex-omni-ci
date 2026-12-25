# frozen_string_literal: true

require 'openssl'

module Omni
  module Privacy
    # An export file at rest: AES-256-GCM with a key of its own. The key is kept on the request, itself encrypted
    # by Omni::SecretBox, and is forgotten with the file.
    module SealedFile
      CHUNK = 64.kilobytes
      NONCE = 12
      TAG = 16

      module_function

      # => the key, encrypted. Layout of `out`: nonce, data, tag.
      def seal(plain, out)
        cipher = OpenSSL::Cipher.new('aes-256-gcm').encrypt
        key = cipher.random_key
        out.write(cipher.random_iv)
        while (chunk = plain.read(CHUNK))
          out.write(cipher.update(chunk))
        end
        out.write(cipher.final, cipher.auth_tag(TAG))
        Omni::SecretBox.encrypt_string(Base64.strict_encode64(key))
      end

      # Raises Omni::SecretBox::DecryptionError when the file was changed: then nothing of `out` may be used.
      def unseal(sealed, encrypted_key, out)
        length = sealed.size - NONCE - TAG
        raise Omni::SecretBox::DecryptionError, 'The file is too short' if length.negative?

        cipher = OpenSSL::Cipher.new('aes-256-gcm').decrypt
        cipher.key = Base64.strict_decode64(Omni::SecretBox.decrypt_string(encrypted_key))
        cipher.iv = sealed.read(NONCE)
        while length.positive? && (chunk = sealed.read([CHUNK, length].min))
          length -= chunk.bytesize
          out.write(cipher.update(chunk))
        end
        cipher.auth_tag = sealed.read(TAG)
        out.write(cipher.final)
      rescue OpenSSL::Cipher::CipherError
        raise Omni::SecretBox::DecryptionError, 'The file was changed'
      end
    end
  end
end
