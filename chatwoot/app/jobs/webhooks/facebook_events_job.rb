class Webhooks::FacebookEventsJob < MutexApplicationJob
  queue_as :default
  # Fonex Omni: a message is processed without the lock rather than dropped.
  retry_on_lock_conflict wait: 1.second, attempts: 8, on_exhaustion: :process_without_lock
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

  def process_without_lock(message)
    Rails.logger.warn("[#{self.class.name}] Processing without lock after lock retry exhaustion")
    response = ::Integrations::Facebook::MessageParser.new(message)
    # A new conversation could race the holder of the lock.
    return self.class.set(wait: 10.seconds).perform_later(message) unless open_conversation?(response)

    process_message(response)
  rescue Omni::MetaAccountProof::Unproven => e
    # Nothing retries an error of this step, so the message starts again as a new job.
    self.class.set(wait: e.class::RETRY_WAIT).perform_later(message)
  end

  def open_conversation?(response)
    page_id, customer_id = [response.recipient_id, response.sender_id].then { |ids| response.echo? ? ids.reverse : ids }
    inboxes = Inbox.where(channel_type: 'Channel::FacebookPage', channel_id: Channel::FacebookPage.where(page_id: page_id).select(:id))
    Conversation.where(contact_inbox_id: ContactInbox.where(inbox_id: inboxes.select(:id), source_id: customer_id).select(:id))
                .where.not(status: :resolved).exists?
  end

  def process_message(response)
    ::Integrations::Facebook::MessageCreator.new(response).perform
  end
end
