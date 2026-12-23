class Messages::InReplyToMessageBuilder
  pattr_initialize [:message!, :in_reply_to!, :in_reply_to_external_id!]

  delegate :conversation, to: :message

  def perform
    set_in_reply_to_attribute if @in_reply_to.present? || @in_reply_to_external_id.present?
  end

  private

  def set_in_reply_to_attribute
    found = in_reply_to_message
    if found
      @message.content_attributes[:in_reply_to_external_id] = found.source_id
      @message.content_attributes[:in_reply_to] = found.id
    elsif campaign_reply_wamid?
      # Keep WhatsApp context.id when it references a sent campaign template not yet inserted into messages.
      @message.content_attributes[:in_reply_to] = nil
    else
      @message.content_attributes[:in_reply_to_external_id] = nil
      @message.content_attributes[:in_reply_to] = nil
    end
  end

  def campaign_reply_wamid?
    return false if @in_reply_to_external_id.blank?
    return false unless @message.incoming? && !@message.private? && @message.inbox&.channel.is_a?(::Channel::Whatsapp)

    # A savepoint: a failed query here must not abort the transaction that is storing the customer's message.
    ActiveRecord::Base.transaction(requires_new: true) { sent_campaign_wamid? }
  rescue StandardError
    false
  end

  def sent_campaign_wamid?
    phone_hmacs, bsuid_hmac = Omni::CampaignRecipientIdentity.for_message(@message)
    scope = Omni::CampaignRecipient.for_account(@message.account_id).joins(:campaign)
                                   .merge(Omni::Campaign.where(account_id: @message.account_id, inbox_id: @message.inbox_id))
    Omni::CampaignRecipientIdentity.matches_scope(scope, phone_hmacs, bsuid_hmac)&.exists?(wamid: @in_reply_to_external_id) || false
  end

  def in_reply_to_message
    return conversation.messages.find_by(id: @in_reply_to) if @in_reply_to.present?

    return conversation.messages.find_by(source_id: @in_reply_to_external_id) if @in_reply_to_external_id

    nil
  end
end
