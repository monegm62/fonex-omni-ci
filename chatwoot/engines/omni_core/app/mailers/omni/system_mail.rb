# frozen_string_literal: true

module Omni
  # In every ApplicationMailer (Devise's too): sends the message through the company's or the
  # installation's mail server, and nothing for a company that is not active.
  module SystemMail
    extend ActiveSupport::Concern

    included { after_action :omni_route_mail }

    private

    def omni_route_mail
      return unless @_mail_was_called

      account = omni_mail_account
      return message.perform_deliveries = false if account && !account.active?
      # An e-mail channel's conversation goes through the channel's own server.
      return if @options&.dig(:delivery_method)

      server = Omni::MailServer.for(account, credential: omni_credential_mail?)
      return unless server

      name, address = Omni::MailServer.sender(server, account)
      message.from = ActionMailer::Base.email_address_with_name(address, name)
      message.delivery_method(Omni::MailServer::Delivery, server: server)
    end

    # nil: an e-mail of the installation itself.
    def omni_mail_account
      @conversation&.account || @portal&.account || Current.account || params&.[](:account)
    end

    def omni_credential_mail?
      is_a?(::Devise::Mailer)
    end
  end
end
