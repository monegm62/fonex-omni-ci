# frozen_string_literal: true

module Omni
  # Where the backups go, who gets the alerts, and what opens a backup on a new server: one row for the installation.
  class BackupSetting < ApplicationRecord
    self.table_name = 'omni.backup_settings'

    def self.current
      first || create_or_find_by!(singleton: true)
    end
  end
end
