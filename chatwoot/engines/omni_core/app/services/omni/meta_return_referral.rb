# frozen_string_literal: true

module Omni
  # Where a known person came back from. Meta sends it as an event of its own, before their next message, and
  # the ad report reads it from a message (Omni::AdReferralRecorder): it waits a day for that message.
  # https://developers.facebook.com/documentation/business-messaging/messenger-platform/webhooks/webhook-events/messaging_referrals
  module MetaReturnReferral
    WAIT = 1.day.to_i

    module_function

    def keep!(messaging)
      person = messaging.dig('sender', 'id')
      return if person.blank? || !messaging['referral'].is_a?(Hash)

      ::Redis::Alfred.set(key(messaging.dig('recipient', 'id'), person), messaging['referral'].to_json, ex: WAIT)
    end

    # Once: the message after next did not come from there.
    def take(page_id, person)
      kept = ::Redis::Alfred.get(key(page_id, person))
      return if kept.blank?

      ::Redis::Alfred.delete(key(page_id, person))
      JSON.parse(kept)
    end

    def key(page_id, person) = "omni:meta_return:#{page_id}:#{person}"
  end
end
