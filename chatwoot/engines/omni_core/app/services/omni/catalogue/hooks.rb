# frozen_string_literal: true

module Omni
  module Catalogue
    # What the catalogue changes in Chatwoot, only for its own messages. Installed by the engine.
    module Hooks
      def self.install!
        { '::Whatsapp::Providers::WhatsappCloudService' => SendHook,
          '::Whatsapp::IncomingMessageBaseService' => ReceiveHook }.each do |name, hook|
          target = name.constantize
          target.prepend(hook) unless target.include?(hook)
        end
      end

      module SendHook
        def send_message(phone_number, message)
          data = message.content_attributes[Outbound::KEY]
          return super unless data.is_a?(Hash)

          send_catalogue_message(phone_number, message, data.to_h.deep_stringify_keys)
        end

        private

        def send_catalogue_message(phone_number, message, data)
          config = Omni::ChannelConfig.find_by(account_id: message.account_id, inbox_id: message.inbox_id)
          unless Omni::Catalogue.enabled?(config)
            message.update!(status: :failed, external_error: 'The product catalogue is switched off for this channel')
            return
          end

          response = HTTParty.post(
            "#{phone_id_path}/messages",
            headers: api_headers,
            body: {
              messaging_product: 'whatsapp', recipient_type: 'individual', context: whatsapp_reply_context(message),
              **recipient_params(phone_number), type: 'interactive',
              interactive: Outbound.payload(data, Omni::Catalogue.settings(config)['catalog_id'])
            }.compact.to_json
          )
          process_response(response, message)
        end
      end

      module ReceiveHook
        private

        def message_content(message)
          return Inbound.order_text(Inbound.order(message), inbox.account.locale) if message[:type] == 'order'

          card = Inbound.referred(message)
          card ? Inbound.question_text(card, inbox.account.locale) : super
        end

        def message_content_attributes(message)
          attrs = super
          attrs[:omni_order] = Inbound.order(message) if message[:type] == 'order'
          card = Inbound.referred(message)
          attrs[:omni_referred_product] = card if card
          attrs
        end

        # A cart is not a file: without this it is looked up as media and marked as missing.
        def attach_files
          super unless message_type == 'order'
        end
      end
    end
  end
end
