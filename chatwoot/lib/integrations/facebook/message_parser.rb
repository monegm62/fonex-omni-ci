# frozen_string_literal: true

class Integrations::Facebook::MessageParser
  # Fonex Omni: the inboxes whose app signed the webhook, added by Omni::MetaWebhookIntake.
  INBOXES_KEY = 'omni_inbox_ids'.freeze

  def initialize(response_json)
    @response = JSON.parse(response_json)
    @messaging = @response['messaging'] || @response['standby']
  end

  def sender_id
    @messaging.dig('sender', 'id')
  end

  def recipient_id
    @messaging.dig('recipient', 'id')
  end

  # nil for a job queued before this was kept.
  def inbox_ids
    @messaging[INBOXES_KEY]
  end

  def time_stamp
    @messaging['timestamp']
  end

  def content
    # Messenger postbacks arrive outside the `message` payload, so we fall back
    # to the visible title first and then to the raw payload identifier.
    @messaging.dig('message', 'text') || postback_title || postback_payload
  end

  def sequence
    @messaging.dig('message', 'seq')
  end

  def attachments
    @messaging.dig('message', 'attachments')
  end

  def identifier
    @messaging.dig('message', 'mid') || @messaging.dig('postback', 'mid')
  end

  def postback_title
    @messaging.dig('postback', 'title')
  end

  def postback_payload
    @messaging.dig('postback', 'payload')
  end

  def delivery
    @messaging['delivery']
  end

  def read
    @messaging['read']
  end

  def read_watermark
    read&.dig('watermark')
  end

  def delivery_watermark
    delivery&.dig('watermark')
  end

  def echo?
    @messaging.dig('message', 'is_echo')
  end

  # Fonex Omni: another app holds the chat (Omni::MetaWebhookIntake).
  def standby?
    @messaging['omni_standby'].present?
  end

  def app_id
    @messaging.dig('message', 'app_id')
  end

  def sent_from_chatwoot_app?
    app_id.present? && app_id.to_s == GlobalConfigService.load('FB_APP_ID', '').to_s
  end

  # From a Click to Messenger ad or an m.me link with a ref; a new thread sends it on the postback.
  def referral
    @messaging.dig('message', 'referral') || @messaging.dig('postback', 'referral') || @messaging['referral']
  end

  def in_reply_to_external_id
    @messaging.dig('message', 'reply_to', 'mid')
  end
end

# Sample Response
# {
#   "sender":{
#     "id":"USER_ID"
#   },
#   "recipient":{
#     "id":"PAGE_ID"
#   },
#   "timestamp":1458692752478,
#   "message":{
#     "mid":"mid.1457764197618:41d102a3e1ae206a38",
#     "seq":73,
#     "text":"hello, world!",
#     "quick_reply": {
#       "payload": "DEVELOPER_DEFINED_PAYLOAD"
#     }
#   }
# }
