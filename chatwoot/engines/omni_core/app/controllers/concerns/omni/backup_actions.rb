# frozen_string_literal: true

module Omni
  # The installation owner's requests for the backups and the alerts.
  module BackupActions
    extend ActiveSupport::Concern

    PLACE = %i[place folder address user endpoint bucket access_key secret].freeze

    included do
      rescue_from Omni::BackupChoices::Refused do |e|
        render json: { error: e.code, message: e.message }, status: e.status
      end
    end

    def show_backup = render_backup(&:show)
    def update_backup_place = render_backup { |backup| backup.place!(params.permit(*PLACE)) }
    def test_backup_place = render_backup(&:test_place!)
    def confirm_backup_host = render_backup { |backup| backup.confirm_host_key!(params[:fingerprint]) }
    def update_backup_emails = render_backup { |backup| backup.emails!(params.permit(emails: [])[:emails]) }
    def test_backup_alert = render_backup(&:test_alert!)
    def update_backup_password = render_backup { |backup| backup.password!(params[:password], params[:password_confirmation]) }

    private

    def render_backup
      response.set_header('Cache-Control', 'no-store')
      render json: { backup: yield(Omni::BackupChoices.new(actor: current_omni_user, request: request)) }
    end
  end
end
