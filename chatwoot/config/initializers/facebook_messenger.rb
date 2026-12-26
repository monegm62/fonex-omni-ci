# ref: https://github.com/jgorset/facebook-messenger#make-a-configuration-provider
class ChatwootFbProvider < Facebook::Messenger::Configuration::Providers::Base
  CHANNEL_APP_SECRET_KEYS = %w[app_secret app_secret_key client_secret api_secret].freeze

  def valid_verify_token?(verify_token)
    return true if Omni::ChannelConfig.meta_verify_token?(verify_token)

    expected_token = GlobalConfigService.load('FB_VERIFY_TOKEN', nil)
    return false if expected_token.blank? || verify_token.blank?

    ActiveSupport::SecurityUtils.secure_compare(verify_token.to_s, expected_token.to_s)
  end

  def app_secret_for(page_id)
    return Omni::MetaTokenSecret.for(page_id) if page_id.is_a?(Channel::FacebookPage)

    channel_app_secret_for(page_id).presence || GlobalConfigService.load('FB_APP_SECRET', '')
  end

  # Without a secret there is nothing to prove; the gem would stop with an error.
  def app_secret_proof_for(page)
    super if app_secret_for(page).present?
  end

  # Fonex Omni: a send names its own channel; by page id alone it could be another company's.
  def access_token_for(page)
    channel_for(page).page_access_token
  end

  private

  def channel_for(page)
    page.is_a?(Channel::FacebookPage) ? page : Channel::FacebookPage.where(page_id: page).last
  end

  def channel_app_secret_for(page)
    channel = channel_for(page)
    return if channel.blank?

    channel_app_secret_candidates(channel).first
  end

  def channel_app_secret_candidates(channel)
    secrets = []
    secrets << channel.app_secret if channel.respond_to?(:app_secret)
    secrets.concat(provider_config_app_secrets(channel))
    secrets.compact_blank.uniq
  end

  def provider_config_app_secrets(channel)
    return [] unless channel.respond_to?(:provider_config)

    provider_config = channel.provider_config.to_h.with_indifferent_access
    CHANNEL_APP_SECRET_KEYS.filter_map { |key| provider_config[key].presence }
  end

  def bot
    Chatwoot::Bot
  end
end

Rails.application.reloader.to_prepare do
  Facebook::Messenger.configure do |config|
    config.provider = ChatwootFbProvider.new
  end

  # One Graph API version for the gems too (lib/meta_graph.rb).
  Facebook::Messenger::Bot.singleton_class.prepend(MetaGraph::MessengerGem)
  Facebook::Messenger::Subscriptions.singleton_class.prepend(MetaGraph::MessengerGem)
  Koala::HTTPService::Request.prepend(MetaGraph::KoalaGem)

  Facebook::Messenger::Bot.on :message do |message|
    Webhooks::FacebookEventsJob.perform_later(message.to_json)
  end

  Facebook::Messenger::Bot.on :delivery do |delivery|
    Rails.logger.info "Recieved delivery status #{delivery.to_json}"
    Webhooks::FacebookDeliveryJob.perform_later(delivery.to_json)
  end

  Facebook::Messenger::Bot.on :read do |read|
    Rails.logger.info "Recieved read status  #{read.to_json}"
    Webhooks::FacebookDeliveryJob.perform_later(read.to_json)
  end

  Facebook::Messenger::Bot.on :message_echo do |message|
    # Add delay to prevent race condition where echo arrives before send message API completes
    # This avoids duplicate messages when echo comes early during API processing
    Webhooks::FacebookEventsJob.set(wait: 2.seconds).perform_later(message.to_json)
  end

  # Fonex Omni: somebody who already has a chat opens it again from an ad or an m.me link.
  Facebook::Messenger::Bot.on :referral do |referral|
    Omni::MetaReturnReferral.keep!(referral.messaging)
  end

  Facebook::Messenger::Bot.on :postback do |postback|
    Webhooks::FacebookEventsJob.perform_later(postback.to_json)
  end
end
