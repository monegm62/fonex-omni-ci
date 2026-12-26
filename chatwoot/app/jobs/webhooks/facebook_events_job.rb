class Webhooks::FacebookEventsJob < MutexApplicationJob
  queue_as :default
  retry_on LockAcquisitionError, wait: 1.second, attempts: 8
  # Fonex Omni: Meta could not say yet which of two companies the Page belongs to.
  retry_on Omni::MetaAccountProof::Unproven, wait: Omni::MetaAccountProof::Unproven::RETRY_WAIT,
                                             attempts: Omni::MetaAccountProof::Unproven::ATTEMPTS

  def perform(message)
    response = ::Integrations::Facebook::MessageParser.new(message)

    key = format(::Redis::Alfred::FACEBOOK_MESSAGE_MUTEX, sender_id: response.sender_id, recipient_id: response.recipient_id)
    with_lock(key) do
      process_message(response)
    end
  end

  def process_message(response)
    ::Integrations::Facebook::MessageCreator.new(response).perform
  end
end
