# frozen_string_literal: true

module Omni
  module Privacy
    # Webhooks that still wait for their receiver hold the text they will send. They name the contact only
    # inside the encrypted text, so each waiting one of the company is read. A sent one keeps no text.
    class WebhookStep
      PART = 500

      def initialize(erased, pace)
        @erased = erased
        @pace = pace
      end

      def call
        conversations = @erased.conversations.pluck(:id).to_set
        waiting = Omni::WebhookDelivery.pending.where(account_id: @erased.account.id)
        waiting.where('id > ?', @pace.cursor.to_i).find_in_batches(batch_size: PART) do |rows|
          rows.each { |row| row.settle!('failed', error: 'erased') if about?(row, conversations) }
          @pace.tick(rows.last.id)
        end
      end

      private

      def about?(row, conversations)
        body = JSON.parse(row.body)
        data = body['data'].to_h
        return conversations.include?(data['id']) if body['type'].to_s.start_with?('conversation.')
        return data['id'] == @erased.contact_id if body['type'].to_s.start_with?('contact.')

        data['contact_id'] == @erased.contact_id || conversations.include?(data['conversation_id'])
      rescue Omni::SecretBox::DecryptionError, JSON::ParserError
        false
      end
    end
  end
end
