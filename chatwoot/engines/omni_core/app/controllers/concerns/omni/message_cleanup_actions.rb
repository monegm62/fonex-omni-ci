# frozen_string_literal: true

module Omni
  # The owner sees what the nightly clean-up of old messages found, and turns it on or off for the whole installation.
  module MessageCleanupActions
    extend ActiveSupport::Concern

    def show_message_cleanup
      render json: { message_cleanup: message_cleanup_state }
    end

    # Turned on only with the number the owner has just seen.
    def update_message_cleanup
      on = ActiveModel::Type::Boolean.new.cast(params[:on]) == true
      installation = Omni::Installation.current
      installation.with_lock do
        refuse_unseen_numbers! if on && installation.message_cleanup_on_at.nil?
        next if on == installation.message_cleanup_on_at.present?

        installation.update!(message_cleanup_on_at: (Time.current if on), message_cleanup_by_user_id: current_omni_user.id)
        Omni::AuditLog.record!(action: "installation.message_cleanup_#{on ? 'on' : 'off'}", actor_user_id: current_omni_user.id,
                               target_type: 'Omni::Installation', target_id: installation.id,
                               metadata: { messages: message_cleanup_state[:messages] }, request: request)
      end
      show_message_cleanup
    end

    private

    def refuse_unseen_numbers!
      state = message_cleanup_state
      refused = Omni::Api::V1::InstallationWorkspacesController::Refused
      raise refused.new('not_counted', 'The messages are still being counted') unless state[:counted]
      raise refused.new('numbers_changed', 'The numbers have changed') unless params[:seen].to_s == state[:messages].to_s
    end

    def message_cleanup_state
      rows = Omni::MessageRetention.includes(:account).to_a
      fresh = rows.select(&:fresh_count?).map(&:account_id)
      # A company of today has no old messages and is counted next night.
      counted = fresh.any? && !::Account.where(created_at: ...2.days.ago).where.not(id: fresh).exists?
      { on: Omni::Installation.message_cleanup_on?, counted: counted, messages: rows.sum { |row| row.found.to_i },
        counted_at: rows.filter_map(&:found_at).max&.iso8601, deleted: rows.sum(&:deleted_total),
        workspaces: message_cleanup_workspaces(rows) }
    end

    def message_cleanup_workspaces(rows)
      files = Omni::LeftFile.where('attempts > 0').group(:account_id).count
      rows.sort_by { |row| [row.failed_night ? 0 : 1, -row.found.to_i] }.map do |row|
        { id: row.account_id, name: row.account.name, months: row.current_months, messages: row.found.to_i, **row.waiting_time,
          failing: row.failed_night.present?, last_good_night: row.walked_night&.iso8601, left_files: files.fetch(row.account_id, 0) }
      end
    end
  end
end
