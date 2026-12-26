# frozen_string_literal: true

# The one Graph API version of every call to Meta (WhatsApp, Messenger, Instagram, comments).
# Installation setting or environment variable META_GRAPH_API_VERSION; the default is below.
# Read Meta's changelog before raising it: https://developers.facebook.com/docs/graph-api/changelog
module MetaGraph
  DEFAULT_VERSION = 'v25.0'

  def self.version
    GlobalConfigService.load('META_GRAPH_API_VERSION', DEFAULT_VERSION).presence || DEFAULT_VERSION
  end

  def self.url(path, host: 'https://graph.facebook.com')
    "#{host}/#{version}/#{path}"
  end

  # facebook-messenger 2.0.1 hard-codes v3.2 and has no setting for it.
  module MessengerGem
    def post(path, options = {}, &)
      file = options[:body].to_s.include?('"attachment":')
      timeouts = file ? Omni::MetaReplyDelivery::FILE_TIMEOUTS : Omni::MetaReplyDelivery::TIMEOUTS
      super(path, options.merge(base_uri: MetaGraph.url('me'), **timeouts), &)
    end

    def delete(path, options = {}, &)
      super(path, options.merge(base_uri: MetaGraph.url('me')), &)
    end
  end

  # Koala sends no version of its own (Meta then uses the app's default).
  module KoalaGem
    def path
      Koala.config.api_version = MetaGraph.version
      super
    end
  end
end
