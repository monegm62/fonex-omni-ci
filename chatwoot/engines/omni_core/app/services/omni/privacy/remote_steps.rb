# frozen_string_literal: true

module Omni
  module Privacy
    # What omni-ai and omni-flows keep about the contact's conversations. They work in small parts and say when
    # one is finished; a service that does not answer makes the request wait.
    class RemoteSteps
      CONVERSATIONS = 100
      MESSAGES = 5_000

      def initialize(erased, pace)
        @erased = erased
        @account_id = erased.account.id
        @pace = pace
      end

      def flows
        purge(Omni::FlowsClient.new)
      rescue Omni::FlowsClient::Error
        raise Unfinished.new('omni-flows', 'unreachable')
      end

      def ai
        purge(Omni::AiServiceClient.new)
      rescue Omni::AiServiceClient::Error
        raise Unfinished.new('omni-ai', 'unreachable')
      end

      private

      def purge(client)
        each_part do |ids|
          until_done { client.purge(account_id: @account_id, conversation_ids: ids) }
          ::Message.unscoped.where(conversation_id: ids).pluck(:id).each_slice(MESSAGES) do |messages|
            until_done { client.purge(account_id: @account_id, conversation_ids: [], message_ids: messages) }
          end
        end
      end

      def each_part
        @erased.conversations.where('id > ?', @pace.cursor.to_i).order(:id).pluck(:id).each_slice(CONVERSATIONS) do |ids|
          yield ids
          @pace.tick(ids.last)
        end
      end

      def until_done
        loop do
          break if yield

          @pace.tick(@pace.cursor)
        end
      end
    end
  end
end
