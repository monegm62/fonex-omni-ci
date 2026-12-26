# frozen_string_literal: true

module Omni
  # Every minute: goes on with requests that are due (a service was down, a job died) and deletes export files
  # after seven days. Also for suspended and closed companies: the law does not stop there.
  class PrivacySweepJob < ApplicationJob
    queue_as :housekeeping

    LIMIT = 100

    def perform
      # The cron queue is above customers' messages; deleting files belongs below them.
      return self.class.perform_later if queue_name.to_s != 'housekeeping'

      Omni::PrivacyRequest.due.order(:next_attempt_at).limit(Omni::Privacy::Runner::LANES).ids.each do |id|
        Omni::PrivacyRequestJob.perform_later(id)
      end
      remove_left_behind
      old = Omni::PrivacyRequest.where.not(file_key_encrypted: nil).where(expires_at: ..Time.current)
      old.order(:expires_at).limit(LIMIT).each { |request| delete_file(request) }
    end

    private

    # The working folder of an export whose worker was killed holds the file in clear.
    def remove_left_behind
      Dir.glob(File.join(Dir.tmpdir, "#{Omni::Privacy::Export::FOLDER}*")).each do |folder|
        FileUtils.remove_entry(folder, true) if File.mtime(folder) < 1.day.ago
      rescue Errno::ENOENT
        next
      end
    end

    def delete_file(request)
      request.delete_file!
    rescue Omni::Privacy::Unfinished
      nil # the next run tries again
    end
  end
end
