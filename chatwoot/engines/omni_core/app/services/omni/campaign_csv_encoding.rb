# frozen_string_literal: true

module Omni
  # Detects UTF-8 (with or without BOM) vs Windows-1256 Arabic encoding by
  # inspecting up to 1 MB of the file without loading the full CSV into memory,
  # avoiding multi-byte UTF-8 split corruption across CSV parser read buffers.
  module CampaignCsvEncoding
    UTF8_BOM = "\xEF\xBB\xBF".b
    SAMPLE_BYTES = 1_048_576

    def self.detect(path)
      File.open(path, 'rb') do |file|
        head = file.read(3).to_s
        return [Encoding::UTF_8, true] if head == UTF8_BOM

        file.rewind
        sample = file.read(SAMPLE_BYTES).to_s
        trim_incomplete_utf8_tail!(sample) unless file.eof?
        encoding = sample.force_encoding(Encoding::UTF_8).valid_encoding? ? Encoding::UTF_8 : Encoding::Windows_1256
        [encoding, false]
      end
    end

    def self.trim_incomplete_utf8_tail!(bytes)
      # Remove up to 3 trailing bytes belonging to a UTF-8 sequence split at SAMPLE_BYTES.
      idx = bytes.bytesize - 1
      count = 0
      while idx >= 0 && count < 3 && (bytes.getbyte(idx) & 0xC0) == 0x80
        idx -= 1
        count += 1
      end
      return unless idx >= 0 && bytes.getbyte(idx) >= 0xC0

      expected = if bytes.getbyte(idx) >= 0xF0
                   4
                 elsif bytes.getbyte(idx) >= 0xE0
                   3
                 else
                   2
                 end
      bytes.slice!(idx..) if (bytes.bytesize - idx) < expected
    end
  end
end
