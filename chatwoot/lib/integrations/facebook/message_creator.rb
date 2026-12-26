# frozen_string_literal: true

class Integrations::Facebook::MessageCreator
  attr_reader :response

  def initialize(response)
    @response = response
  end

  def perform
    # begin
    return if response.echo? && response.sent_from_chatwoot_app?
    # Fonex Omni: a channel's own Meta app has another id than the installation's.
    return if response.echo? && Omni::MetaReplyDelivery.sent_by_us?(response.identifier)

    if agent_message_via_echo?
      create_agent_message
    else
      create_contact_message
    end
    # rescue => e
    # ChatwootExceptionTracker.new(e).capture_exception
    # end
  end

  private

  def agent_message_via_echo?
    # echoes of chatwoot-sent messages are skipped in perform; a remaining echo means an agent
    # replied from the fb page directly (mobile / web messenger), so handle it as an agent message
    response.echo?
  end

  def pages(page_id)
    found = Omni::MetaAccountProof.entitled_pages(page_id)
    response.inbox_ids ? found.select { |page| response.inbox_ids.include?(page.inbox&.id) } : found
  end

  def create_agent_message
    pages(response.sender_id).each do |page|
      next if Omni::CompanyStatus.closed?(page.account_id)

      mb = Messages::Facebook::MessageBuilder.new(response, page.inbox, outgoing_echo: true)
      mb.perform
    end
  end

  def create_contact_message
    pages(response.recipient_id).each do |page|
      next if Omni::CompanyStatus.closed?(page.account_id)

      mb = Messages::Facebook::MessageBuilder.new(response, page.inbox)
      mb.perform
    end
  end
end
