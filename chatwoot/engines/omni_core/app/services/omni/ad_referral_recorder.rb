# frozen_string_literal: true

module Omni
  # Turns the referral a channel put on an incoming message into one row per conversation.
  module AdReferralRecorder
    SOURCE_TYPES = { 'ad' => 'ad', 'ads' => 'ad', 'post' => 'post', 'shortlink' => 'link' }.freeze

    module_function

    def record!(message)
      attrs = normalize(message.content_attributes&.dig('referral'))
      return unless attrs && message.incoming?

      Omni::AdReferral.transaction(requires_new: true) do
        Omni::AdReferral.create!(attrs.merge(account_id: message.account_id, conversation_id: message.conversation_id,
                                             message_id: message.id, platform: platform_of(message),
                                             received_at: message.created_at))
      end
    rescue ActiveRecord::RecordNotUnique
      nil # the conversation already has its source
    end

    # WhatsApp (and Twilio) send source_type/source_id; Messenger and Instagram send source/ad_id.
    def normalize(raw)
      return unless raw.is_a?(Hash)

      raw = raw.deep_stringify_keys
      source_id = text(raw['source_id'] || raw['ad_id'])
      ref = text(raw['ref'])
      type = type_of(raw, ref)
      return unless type && (source_id || ref)

      { source_type: type, source_id: source_id, ref: ref, source_url: link(raw['source_url']),
        body: text(raw['body'], 1024), click_id: text(raw['ctwa_clid'], 512) }.merge(creative(raw))
    end

    def type_of(raw, ref)
      SOURCE_TYPES[(raw['source_type'] || raw['source']).to_s.downcase] || ('link' if ref)
    end

    # Messenger and Instagram put the ad's title and media under ads_context_data.
    def creative(raw)
      context = raw['ads_context_data'].is_a?(Hash) ? raw['ads_context_data'] : {}
      { headline: text(raw['headline'] || context['ad_title']),
        image_url: link(raw['image_url'] || context['photo_url'] || raw['thumbnail_url']),
        video_url: link(raw['video_url'] || context['video_url']) }
    end

    def text(value, max = 255)
      value.to_s.strip.presence&.slice(0, max)
    end

    # Only https links are kept: the agent's browser is the only one that ever loads them.
    def link(value)
      url = value.to_s.strip
      url if url.start_with?('https://') && url.length <= 2048
    end

    def platform_of(message)
      conversation = message.conversation
      return 'instagram' if conversation.additional_attributes&.dig('type') == 'instagram_direct_message'

      case conversation.inbox.channel_type
      when 'Channel::Whatsapp', 'Channel::TwilioSms' then 'whatsapp'
      when 'Channel::Instagram' then 'instagram'
      else 'messenger'
      end
    end
  end
end
