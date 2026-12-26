# frozen_string_literal: true

require 'digest'

module Omni
  # The secret of the app a Page's token belongs to. Meta refuses a send whose proof is made with
  # another app's, and a channel can hold a secret of its own beside the installation's app.
  module MetaTokenSecret
    KEEP = 30.days
    INVALID_PROOF = 100

    module_function

    def for(page)
      secrets = { 'own' => page.app_secret, 'installation' => GlobalConfigService.load('FB_APP_SECRET', nil).presence }
      return secrets.values.compact.first if secrets.values.compact.uniq.size < 2

      secrets.fetch(kept(page, secrets) || 'own')
    end

    # nil while Meta does not say.
    def kept(page, secrets)
      key = "omni:meta_token_secret:#{page.id}:#{Digest::SHA256.hexdigest([page.page_access_token, *secrets.values].join(':'))}"
      ::Redis::Alfred.get(key) || ask(page, secrets['own'])&.tap { |answer| ::Redis::Alfred.set(key, answer, ex: KEEP) }
    end

    def ask(page, own)
      Omni::MetaGraphClient.new.token_owner(access_token: page.page_access_token, app_secret: own) && 'own'
    rescue Omni::MetaGraphClient::ApiError => e
      'installation' if e.code == INVALID_PROOF
    end
  end
end
