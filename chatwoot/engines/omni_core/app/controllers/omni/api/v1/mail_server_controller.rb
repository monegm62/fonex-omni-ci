# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Organization -> Email: the company's own mail server for system e-mail. Admin only.
      class MailServerController < BaseController
        include Omni::MailServerActions

        before_action -> { require_role!('admin') }

        private

        def mail_server_account = current_workspace
      end
    end
  end
end
