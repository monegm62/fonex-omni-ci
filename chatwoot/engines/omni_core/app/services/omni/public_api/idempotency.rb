# frozen_string_literal: true

module Omni
  module PublicApi
    # One write per Idempotency-Key. The claim and the write are one transaction: a crash leaves neither,
    # and a second call with the same key waits for the first, then gets its record.
    class Idempotency
      FORMAT = /\A[\x21-\x7E]{1,100}\z/
      WAIT = '5s'
      TYPES = { 'contact' => '::Contact', 'conversation' => '::Conversation', 'message' => '::Message', 'ticket' => 'Omni::Ticket' }.freeze

      def initialize(api_key:, token:, fingerprint:)
        @api_key = api_key
        @token = token.to_s
        @fingerprint = Digest::SHA256.hexdigest(fingerprint)
        raise Error.new('idempotency_key_required', 'Send an Idempotency-Key header', status: :bad_request) unless FORMAT.match?(@token)
      end

      # => [record, status, replayed]
      def run(status)
        Omni::ApiRequest.transaction do
          Omni::ApiRequest.connection.execute("SET LOCAL lock_timeout = '#{WAIT}'")
          id = claim
          next replay unless id

          record = yield
          Omni::ApiRequest.where(id: id).update_all(status: status, resource_type: type_of(record), resource_id: record.id)
          [record, status, false]
        end
      end

      private

      # nil when the key was used before.
      def claim
        Omni::ApiRequest.insert_all(
          [{ api_key_id: @api_key.id, idempotency_key: @token, fingerprint: @fingerprint, created_at: Time.current }], returning: :id
        ).rows.dig(0, 0)
      end

      def replay
        done = Omni::ApiRequest.find_by!(api_key_id: @api_key.id, idempotency_key: @token)
        unless done.fingerprint == @fingerprint
          raise Error.new('idempotency_key_reused', 'This Idempotency-Key was used for another call', status: :unprocessable_entity)
        end

        record = TYPES.fetch(done.resource_type).constantize.find_by!(id: done.resource_id, account_id: @api_key.account_id)
        [record, done.status, true]
      end

      def type_of(record)
        TYPES.key("::#{record.class.name}") || TYPES.key(record.class.name)
      end
    end
  end
end
