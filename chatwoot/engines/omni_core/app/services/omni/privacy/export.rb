# frozen_string_literal: true

require 'csv'

module Omni
  module Privacy
    # Builds the file of one export: each list as JSON and as CSV, in one ZIP, encrypted. The masking switch
    # does not apply inside: the person asked for their own data.
    class Export
      FOLDER = 'omni-privacy-export'

      def initialize(request, pace:)
        @request = request
        @pace = pace
      end

      def call
        # A run that died may have left one.
        Files.delete!('Omni::PrivacyRequest', [@request.id])
        Dir.mktmpdir(FOLDER) do |folder|
          zip = File.join(folder, 'export.zip')
          File.open(zip, 'wb') { |out| write_zip(out, folder) }
          store(zip, File.join(folder, 'export.sealed'))
        end
      end

      private

      def write_zip(out, folder)
        writer = ZipWriter.new(out)
        lists = content.lists
        counts = lists.to_h { |name, rows| [name, write_list(writer, folder, name, rows)] }
        writer.add('about.json', StringIO.new(JSON.pretty_generate(about(counts))))
        writer.finish
      end

      def content
        account = @request.account
        subject = Subject.find!(account, @request.subject_type, @request.subject_id)
        raise Refused, 'already_erased' if subject.erased?

        (subject.contact? ? ContactContent : UserContent).new(account, subject.record, @pace)
      rescue ActiveRecord::RecordNotFound
        raise Refused, 'not_found'
      end

      def about(counts)
        { company: @request.account.name, person: { type: @request.subject_type, id: @request.subject_id },
          made_at: Time.current.iso8601, request: @request.id, lists: counts }
      end

      # Both files row by row; the columns of the CSV are those of the first row.
      def write_list(writer, folder, name, rows)
        json = File.join(folder, "#{name}.json")
        csv = File.join(folder, "#{name}.csv")
        count = 0
        File.open(json, 'w') do |json_out|
          File.open(csv, 'w') do |csv_out|
            json_out.write('[')
            csv_out.write(Omni::InboxExportService::CSV_UTF8_BOM)
            rows.each do |row|
              csv_out.write(row.keys.to_csv) if count.zero?
              csv_out.write(row.values.map { |value| cell(value) }.to_csv)
              json_out.write(count.zero? ? "\n" : ",\n", JSON.generate(row))
              count += 1
              @pace.tick if (count % 1_000).zero?
            end
            json_out.write("\n]\n")
          end
        end
        [json, csv].each { |path| File.open(path, 'rb') { |io| writer.add(File.basename(path), io) } }
        File.delete(json, csv)
        count
      end

      def cell(value)
        Omni::InboxExportService.neutralize_csv_cell(value.is_a?(Hash) || value.is_a?(Array) ? value.to_json : value)
      end

      def store(zip, sealed)
        key = File.open(zip, 'rb') { |plain| File.open(sealed, 'wb') { |out| SealedFile.seal(plain, out) } }
        File.open(sealed, 'rb') do |io|
          # identify: false, the bytes mean nothing.
          blob = ::ActiveStorage::Blob.create_and_upload!(io: io, filename: "privacy-#{@request.id}.bin",
                                                          content_type: 'application/octet-stream', identify: false)
          @request.file.attach(blob)
        end
        @request.update!(file_key_encrypted: key)
      end
    end
  end
end
