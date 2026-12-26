# frozen_string_literal: true

require 'zlib'

module Omni
  module Privacy
    # Writes a ZIP file part by part, so that a large export never sits in memory. Each file's size follows its
    # data (a data descriptor), because it is not known before.
    class ZipWriter
      CHUNK = 64.kilobytes
      # Bit 3: sizes follow the data. Bit 11: names are UTF-8.
      FLAGS = 0x0808
      DEFLATE = 8
      # 1 January 1980, the earliest date the format knows.
      DATE = 0x0021
      LIMIT = 0xFFFFFFFF

      def initialize(out)
        @out = out
        @entries = []
        @offset = 0
      end

      # Adds the whole of `io` as `name`.
      def add(name, io)
        name = name.b
        start = @offset
        write([0x04034b50, 20, FLAGS, DEFLATE, 0, DATE, 0, 0, 0, name.bytesize, 0].pack('VvvvvvVVVvv'), name)
        crc, packed, size = deflate(io)
        write([0x08074b50, crc, packed, size].pack('VVVV'))
        raise ArgumentError, 'The export is too large for a ZIP file' if @offset > LIMIT

        @entries << [name, crc, packed, size, start]
      end

      def finish
        start = @offset
        @entries.each do |name, crc, packed, size, position|
          write([0x02014b50, 20, 20, FLAGS, DEFLATE, 0, DATE, crc, packed, size, name.bytesize, 0, 0, 0, 0, 0, position]
                .pack('VvvvvvvVVVvvvvvVV'), name)
        end
        write([0x06054b50, 0, 0, @entries.size, @entries.size, @offset - start, start, 0].pack('VvvvvVVv'))
      end

      private

      def deflate(io)
        zip = Zlib::Deflate.new(Zlib::DEFAULT_COMPRESSION, -Zlib::MAX_WBITS)
        crc = 0
        before = @offset
        while (chunk = io.read(CHUNK))
          crc = Zlib.crc32(chunk, crc)
          write(zip.deflate(chunk))
        end
        write(zip.finish)
        [crc, @offset - before, zip.total_in]
      ensure
        zip&.close
      end

      def write(*parts)
        parts.each do |part|
          @out.write(part)
          @offset += part.bytesize
        end
      end
    end
  end
end
