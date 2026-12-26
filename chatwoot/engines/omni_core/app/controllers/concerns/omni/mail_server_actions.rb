# frozen_string_literal: true

module Omni
  # The Email screen's three requests; the controller says whose server it is (mail_server_account).
  module MailServerActions
    extend ActiveSupport::Concern

    PARAMS = %i[enabled host port security username password sender_name sender_email].freeze

    included do
      rescue_from Omni::MailSettings::Refused do |e|
        render json: { error: e.code, message: e.message }, status: e.status
      end
    end

    def mail_server
      render json: { mail_server: mail_settings.show }
    end

    def update_mail_server
      render json: { mail_server: mail_settings.update!(params.permit(*PARAMS)) }
    end

    def test_mail_server
      render json: mail_settings.test!
    end

    private

    def mail_settings
      Omni::MailSettings.new(account: mail_server_account, actor: current_omni_user, request: request)
    end
  end
end
