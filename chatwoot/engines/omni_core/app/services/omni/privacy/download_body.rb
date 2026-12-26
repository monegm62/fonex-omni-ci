# frozen_string_literal: true

module Omni
  module Privacy
    # The opened export file as a response. The clear copy lives only until the last byte is sent.
    class DownloadBody
      def initialize(request)
        @file = Tempfile.create('omni-privacy', binmode: true)
        # No name on the disk: gone with the process, whatever happens.
        File.unlink(@file.path) unless Gem.win_platform?
        request.file.blob.open { |sealed| SealedFile.unseal(sealed, request.file_key_encrypted, @file) }
        @file.rewind
      end

      def size = @file.size

      def each
        while (chunk = @file.read(SealedFile::CHUNK))
          yield chunk
        end
      end

      def close
        @file.close
      end
    end
  end
end
