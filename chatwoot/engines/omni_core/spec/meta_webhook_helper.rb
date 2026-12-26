# frozen_string_literal: true

# Connected Messenger, Instagram and comment channels, and webhook bodies as Meta documents them.
module MetaWebhookHelper
  JSON_ANSWER = { 'Content-Type' => 'application/json' }.freeze

  def self.included(base)
    base.include ActiveJob::TestHelper
    base.before do
      InstallationConfig.where(name: %w[FB_APP_SECRET FB_VERIFY_TOKEN INSTAGRAM_APP_SECRET INSTAGRAM_VERIFY_TOKEN]).delete_all
      GlobalConfig.clear_cache
      Redis::Alfred.with { |conn| conn.keys('*{AUTHORIZATION,omni:meta}*').each { |key| conn.del(key) } }
      stub_request(:any, /graph\.(facebook|instagram)\.com/)
        .to_return(status: 200, body: { success: true, id: 'customer-1', name: 'Mona' }.to_json, headers: JSON_ANSWER)
    end
    base.after { GlobalConfig.clear_cache }
  end

  # proof: nil for a Messenger channel as it was connected before the check.
  def connect(kind, external_id, account:, secret: nil, proof: 'verified', tag: "#{kind}_#{external_id}".tr('-', '_'))
    inbox = Inbox.create!(account: account, name: tag, channel: meta_channel(kind, external_id, account))
    Omni::ChannelConfig.new(account: account, inbox: inbox, channel_kind: kind, tag: tag, external_account_id: external_id,
                            account_proof: (proof if kind == 'messenger')).tap do |config|
      token = kind.start_with?('instagram') ? 'access_token' : 'page_access_token'
      config.credentials = { 'app_secret' => secret, token => 'page-token-0123456789' }.compact
      config.save!
    end
  end

  def meta_channel(kind, external_id, account)
    token = 'page-token-0123456789'
    case kind
    when 'messenger'
      Channel::FacebookPage.create!(account: account, page_id: external_id, page_access_token: token, user_access_token: token)
    when 'instagram_dm'
      Channel::Instagram.create!(account: account, instagram_id: external_id, access_token: token, expires_at: 50.days.from_now)
    else
      Channel::Api.create!(account: account, additional_attributes: { 'omni_channel_kind' => kind })
    end
  end

  def page_message(page_id, mid, text = 'Hello', from: 'customer-1')
    { sender: { id: from }, recipient: { id: page_id }, timestamp: 1_700_000_000_000, message: { mid: mid, text: text } }
  end

  def page_comment(id)
    { field: 'feed', value: { item: 'comment', verb: 'add', post_id: 'post-1', comment_id: id, message: 'price?',
                              from: { id: 'fan-1', name: 'Hana' }, created_time: Time.current.to_i } }
  end

  def instagram_comment(id)
    { field: 'comments', value: { id: id, text: 'price?', from: { id: 'fan-1', username: 'hana' }, media: { id: 'media-1' } } }
  end

  def meta_body(object, id, **events)
    { object: object, entry: [{ id: id, time: 1_700_000_000_000, **events }] }
  end

  def post_signed(path, body, secret)
    json = body.is_a?(String) ? body : body.to_json
    post path, params: json, headers: { 'CONTENT_TYPE' => 'application/json',
                                        'X-Hub-Signature-256' => "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', secret, json)}" }
    perform_enqueued_jobs(only: [Webhooks::FacebookEventsJob, Webhooks::InstagramEventsJob, Omni::MetaCommentIngestJob])
    response
  end

  def texts(config) = config.inbox.messages.order(:id).pluck(:content)
end
