# frozen_string_literal: true

module Omni
  module Privacy
    # The erased persons outside the database, one small file each: id, date and request only. A restored backup
    # brings back who was erased after it was made; these files say whose erase must be repeated. One file per
    # person, because a restore writes the files of the backup over the ones that are there.
    module ErasedList
      module_function

      def folder
        Pathname(ENV['OMNI_ERASED_LIST_DIR'].presence || Rails.root.join(Rails.env.test? ? 'tmp/privacy-erased' : 'storage/privacy-erased'))
      end

      def write!(subject, request)
        FileUtils.mkdir_p(folder)
        # merged_ids: a backup from before a merge has those contacts as persons of their own.
        entry = { account_id: subject.account_id, subject_type: subject.subject_type, subject_id: subject.subject_id,
                  merged_ids: request.subject_data['merged_ids'].to_a, erased_at: subject.erased_at.utc.iso8601(6),
                  request_id: request.id, keep_text: request.keep_text? }
        path = folder.join("#{subject.erased_at.utc.strftime('%Y%m%d%H%M%S')}-#{subject.subject_type}-#{subject.subject_id}.json")
        File.write(path, entry.to_json)
      rescue SystemCallError => e
        Rails.logger.error("[Omni::Privacy::ErasedList] #{e.class}")
        raise Unfinished.new('storage', 'erased_list')
      end

      def entries
        folder.glob('*.json').sort.filter_map do |path|
          JSON.parse(path.read)
        rescue JSON::ParserError
          warn "Not readable: #{path}"
        end
      end
    end
  end
end
