# frozen_string_literal: true

require 'csv'

module Omni
  # Streaming CSV parser for WhatsApp campaign audiences. Validates extension,
  # filename rules (40-char limit before special chars), plain-text sniffing
  # (rejects RTF/binary), delimiter, phone column presence, row and byte limits.
  class CampaignCsvParser
    MAX_ROWS = 100_000
    MAX_BYTES = 20 * 1024 * 1024
    MAX_FILE_NAME_LENGTH = 40
    SNIFF_BYTES = 4096
    PHONE_PEEK_ROWS = 20
    VALID_STEM_REGEX = /\A[\p{L}\p{N}_.-]+\z/
    BINARY_SIGNATURES = ["PK\x03\x04".b, '%PDF'.b, "\xD0\xCF\x11\xE0".b].freeze
    PHONE_HEADER_TERMS = %w[phone mobile whatsapp tel number msisdn contact هاتف الهاتف رقم الرقم جوال موبايل واتساب واتس].freeze

    class Error < StandardError
      attr_reader :error_key

      def initialize(error_key, message = nil)
        @error_key = error_key.to_s
        super(message || @error_key)
      end
    end

    def self.stream(path:, original_filename:, &)
      new(path: path, original_filename: original_filename).stream(&)
    end

    def initialize(path:, original_filename:)
      @path = path.to_s
      @base_name = File.basename(original_filename.to_s)
    end

    def stream(&)
      validate_filename!
      validate_file_size!
      sniff_plain_text!

      encoding, has_bom = Omni::CampaignCsvEncoding.detect(@path)
      mode = encoding == Encoding::UTF_8 ? 'rb:UTF-8' : "rb:#{encoding.name}:UTF-8"
      File.open(@path, mode, invalid: :replace, undef: :replace, replace: '') do |file|
        file.seek(3, IO::SEEK_SET) if has_bom
        parse_stream(file, &)
      end
    rescue CSV::MalformedCSVError
      raise Error.new('not_plain_csv', 'File is not a valid plain-text CSV')
    end

    private

    def validate_filename!
      raise Error.new('only_csv', 'Only .csv files can be uploaded') unless File.extname(@base_name).casecmp?('.csv')
      raise Error.new('file_name_too_long', 'File name exceeds 40 characters') if @base_name.length > MAX_FILE_NAME_LENGTH

      stem = @base_name.sub(/\.csv\z/i, '')
      return if VALID_STEM_REGEX.match?(stem)

      raise Error.new('file_name_special_chars', 'File name must not contain spaces or special characters')
    end

    def validate_file_size!
      raise Error.new('empty_file', 'Uploaded file is empty') if !File.exist?(@path) || File.empty?(@path)
      raise Error.new('file_too_large', 'File exceeds the 20 MB limit') if File.size(@path) > MAX_BYTES
    end

    def sniff_plain_text!
      sample = File.binread(@path, SNIFF_BYTES).to_s
      stripped = sample.lstrip
      raise Error.new('not_plain_csv', 'RTF document detected') if stripped.start_with?('{\rtf'.b, '{\RTF'.b)
      raise Error.new('not_plain_csv', 'Binary file detected') if BINARY_SIGNATURES.any? { |sig| sample.start_with?(sig) }
      raise Error.new('not_plain_csv', 'Binary NUL byte detected') if sample.include?("\x00".b)
    end

    def parse_stream(file, &)
      header_line = read_first_non_blank_line(file)
      raise Error.new('empty_file', 'CSV file has no header row') if header_line.nil?

      sep = detect_separator(header_line)
      columns = Array(CSV.parse_line(header_line, col_sep: sep)).map { |col| col.to_s.strip }
      validate_first_header!(columns)

      row_count = stream_data_rows(CSV.new(file, col_sep: sep), columns, &)
      raise Error.new('empty_file', 'CSV file contains no data rows') if row_count.zero?

      { file_name: @base_name, columns: columns, row_count: row_count }
    end

    def read_first_non_blank_line(file)
      while (line = file.gets)
        return line unless line.strip.empty?
      end
      nil
    end

    def detect_separator(header_line)
      commas = header_line.count(',')
      semicolons = header_line.count(';')
      semicolons > commas ? ';' : ','
    end

    def validate_first_header!(columns)
      # A phone number as the first header cell means the file has no header row, and its first row would be lost.
      return if columns.first.present? && !phone_value?(columns.first)

      raise Error.new('missing_phone_column', 'First column must contain phone numbers under a header row')
    end

    def stream_data_rows(csv, columns, &)
      buffer = []
      phone_seen = phone_header?(columns.first)
      row_count = 0

      while (raw_row = csv.gets)
        row = raw_row.map { |cell| cell.to_s.strip }
        next if row.all?(&:empty?)

        row_count += 1
        raise Error.new('too_many_rows', "CSV exceeds #{MAX_ROWS} rows") if row_count > MAX_ROWS

        phone_seen = handle_stream_row(row, phone_seen, buffer, &)
      end

      raise Error.new('missing_phone_column', 'First column must contain phone numbers') if row_count.positive? && !phone_seen

      row_count
    end

    def handle_stream_row(row, phone_seen, buffer, &)
      if phone_seen
        yield row
        return true
      end

      buffer << row
      if looks_like_phone?(row.first)
        flush_buffer!(buffer, &)
        return true
      end
      raise Error.new('missing_phone_column', 'First column must contain phone numbers') if buffer.size >= PHONE_PEEK_ROWS

      false
    end

    def flush_buffer!(buffer, &)
      buffer.each(&)
      buffer.clear
    end

    def phone_header?(header)
      normalized = header.to_s.downcase
      PHONE_HEADER_TERMS.any? { |term| normalized.include?(term) }
    end

    def phone_value?(value)
      Omni::CampaignPhoneNormalizer.to_ascii_digits(value).gsub(Omni::CampaignPhoneNormalizer::STRIP_REGEX, '').match?(/\A\+?\d{6,}\z/)
    end

    def looks_like_phone?(value)
      digits = Omni::CampaignPhoneNormalizer.to_ascii_digits(value).gsub(/\D/, '')
      digits.length >= 6
    end
  end
end
