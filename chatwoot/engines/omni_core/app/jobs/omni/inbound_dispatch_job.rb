# frozen_string_literal: true

module Omni
  # Dispatches a conversation's waiting messages in the order they arrived, one job at a time.
  class InboundDispatchJob < ApplicationJob
    # Not omni_ai: long AI runs there must not delay who answers a customer.
    queue_as :high

    BUSY_WAIT = 1.second
    RETRY_WAIT = 5.seconds
    # A message that still cannot be dispatched after this long stops holding the later ones.
    GIVE_UP_AFTER = 30.seconds

    def perform(account_id, conversation_id)
      conversation = ::Conversation.find_by(id: conversation_id, account_id: account_id)
      return unless conversation

      lock = Omni::AiRunLock.new(conversation.id, namespace: 'dispatch')
      loop do
        # The holder normally takes our message too; this covers one that arrived as it finished.
        return later(account_id, conversation_id) unless lock.acquire

        begin
          return retry_later(account_id, conversation_id) unless drain(lock, conversation)
        ensure
          lock.release
        end
        break unless ready?(conversation)
      end
    end

    private

    # false: the first waiting message failed and is to be tried again.
    def drain(lock, conversation)
      while ready?(conversation)
        return true unless lock.renew!

        id = Omni::InboundDispatcher.next_pending_id(conversation.id)
        message = conversation.messages.find_by(id: id)
        return false if message && !dispatched?(message)

        Omni::InboundDispatcher.done!(conversation.id, id)
      end
      true
    end

    def dispatched?(message)
      Omni::InboundDispatcher.dispatch(message)
      true
    rescue StandardError => e
      Rails.logger.error("[Omni::InboundDispatchJob] dispatch of message #{message.id} failed: #{e.class}")
      return false unless failing_too_long?(message.id)

      Omni::InboundDispatcher.give_up(message)
      true
    end

    def failing_too_long?(message_id)
      key = "omni:dispatch:failing:#{message_id}"
      ::Redis::Alfred.set(key, Time.current.to_f.to_s, nx: true, ex: Omni::InboundDispatcher::PENDING_TTL)
      Time.current.to_f - ::Redis::Alfred.get(key).to_f >= GIVE_UP_AFTER
    end

    def retry_later(account_id, conversation_id)
      self.class.set(wait: RETRY_WAIT).perform_later(account_id, conversation_id)
    end

    # A voice note still being transcribed goes first: its release queues it and runs this again.
    def ready?(conversation)
      Omni::InboundDispatcher.next_pending_id(conversation.id).present? && !Omni::VoiceTranscription.waiting_in?(conversation)
    end

    def later(account_id, conversation_id)
      return unless Omni::InboundDispatcher.next_pending_id(conversation_id)

      self.class.set(wait: BUSY_WAIT).perform_later(account_id, conversation_id)
    end
  end
end
