# A WhatsApp Business payload can carry several business accounts and numbers, and the job routes each one
# on its own. So the signature has to belong to every one of them that is connected here. One that is not
# connected is not refused (Meta would retry and may disable the webhook): the job finds no channel for it.
# The installation app secret belongs to the operator and is trusted for any payload.
module WhatsappPayloadSignatureVerification
  # Meta batches at most 1000 updates; unconnected numbers are looked up before anything can refuse them.
  MAX_CHANGES = 1000

  private

  def valid_meta_signature?
    return false unless meta_signature&.start_with?(MetaTokenVerifyConcern::META_SIGNATURE_PREFIX)
    return true if signed_with_installation_secret?

    claims = payload_claims
    return false if claims.nil?
    return signed_for_unknown_numbers? if claims.first.nil?

    claims.all? { |channels| signed_by_any?(channels) }
  end

  # Nothing connected is named: the URL channel answers, else the business account ids.
  def signed_for_unknown_numbers?
    signed_by_any?(whatsapp_channel ? [whatsapp_channel] : payload_entries.flat_map { |entry| waba_channels(entry[:id]) })
  end

  # Account events fan out by business account id. Limit them to the channels whose secret signed the
  # payload; nil means no limit (installation secret, or nothing to limit).
  def verified_account_channel_ids
    entries = payload_entries.to_a
    return if entries.none? { |entry| entry[:changes].to_a.any? { |change| account_level_change?(change) } }
    return if signed_with_installation_secret?

    entries.flat_map { |entry| waba_channels(entry[:id]) }.select { |channel| signed_by_any?([channel]) }.map(&:id).uniq
  end

  # A 360dialog channel is not signed, so its payload must stay inside that channel.
  def confined_to_channel?(channel)
    entries = payload_entries
    return false if entries.nil?

    entries.flat_map { |entry| entry[:changes].to_a }.all? do |change|
      metadata = change_metadata(change)
      !account_level_change?(change) && (metadata.nil? || [nil, channel].include?(metadata_channel(metadata)))
    end
  end

  # The candidate channels of every connected identity the payload names; each list needs a verifying secret.
  # Looked up one at a time: an unsigned payload stops at the first connected one.
  def payload_claims
    entries = payload_entries
    return if entries.nil?

    Enumerator.new do |claims|
      entries.each do |entry|
        # The stored business account id can be stale, so messages are matched by number alone.
        account_event = entry[:changes].to_a.any? { |change| account_level_change?(change) }
        channels = account_event ? waba_channels(entry[:id]) : []
        claims << channels if channels.any?
        entry[:changes].to_a.each do |change|
          channel = metadata_channel(change_metadata(change))
          claims << [channel] if channel
        end
      end
    end
  end

  # The entries of a WhatsApp Business payload, or nil when its shape is not one we can check.
  def payload_entries
    return [] unless meta_payload[:object] == 'whatsapp_business_account' && !meta_payload[:entry].nil?

    entries = meta_payload[:entry]
    return unless entries.is_a?(Array) && entries.all? { |entry| well_formed_entry?(entry) }

    # An entry without changes still costs a lookup by its id.
    entries if entries.sum { |entry| [entry[:changes].to_a.size, 1].max } <= MAX_CHANGES
  end

  def well_formed_entry?(entry)
    return false unless entry.respond_to?(:key?)

    changes = entry[:changes]
    changes.nil? || (changes.is_a?(Array) && changes.all? { |change| change.respond_to?(:key?) })
  end

  def change_metadata(change)
    value = change[:value]
    value[:metadata].presence if value.respond_to?(:key?)
  end

  def account_level_change?(change)
    Omni::WhatsappAccountEventHandler.account_level_field?(change[:field])
  end

  def metadata_channel(metadata)
    return unless metadata.respond_to?(:key?)

    Whatsapp::WebhookChannelFinderService.new(
      display_phone_number: metadata[:display_phone_number],
      phone_number_id: metadata[:phone_number_id]
    ).perform
  end

  def waba_channels(waba_id)
    return [] if waba_id.blank?

    Channel::Whatsapp.where(provider: 'whatsapp_cloud')
                     .where("provider_config->>'business_account_id' = ?", waba_id.to_s)
                     .to_a
  end

  def meta_signature
    request.headers[MetaTokenVerifyConcern::META_SIGNATURE_HEADER]
  end

  def signed_with_installation_secret?
    signature_matches_secret?(GlobalConfigService.load('WHATSAPP_APP_SECRET', nil))
  end

  def signed_by_any?(channels)
    channels.flat_map { |channel| channel_meta_app_secrets(channel) }.uniq.any? { |secret| signature_matches_secret?(secret) }
  end

  def signature_matches_secret?(secret)
    return false if secret.blank? || meta_signature.blank?

    expected = "#{MetaTokenVerifyConcern::META_SIGNATURE_PREFIX}#{OpenSSL::HMAC.hexdigest('SHA256', secret, meta_request_body)}"
    ActiveSupport::SecurityUtils.secure_compare(expected, meta_signature)
  end
end
