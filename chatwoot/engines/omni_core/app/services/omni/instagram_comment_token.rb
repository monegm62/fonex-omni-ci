# frozen_string_literal: true

module Omni
  # The token a comments channel answers with. One made with Instagram Login ends after 60 days, and only its
  # owner can renew it: the message channel of the same account does, else this does, once a day.
  # https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login#refresh-a-long-lived-token
  module InstagramCommentToken
    RENEW_BEFORE = 10.days
    URL = 'https://graph.instagram.com/refresh_access_token'

    module_function

    def current(config)
      own = config.credentials.values_at('page_access_token', 'access_token').compact_blank.first
      return own unless Omni::MetaPageSubscriber.instagram_login?(config)

      message_channel(config)&.access_token.presence || own
    end

    # Of this company only: another one's token is not ours to use.
    def message_channel(config)
      ::Channel::Instagram.instagram_login.find_by(account_id: config.account_id, instagram_id: config.external_account_id)
    end

    def renew_all!
      due = Omni::ChannelConfig.where(channel_kind: 'instagram_comments', enabled: true)
      due.where(token_expires_at: nil).or(due.where(token_expires_at: ..RENEW_BEFORE.from_now)).find_each do |config|
        renew!(config) unless Omni::CompanyStatus.closed?(config.account_id)
      rescue StandardError => e
        Rails.logger.warn("[InstagramCommentToken] channel_config_id=#{config.id} #{e.class}")
      end
    end

    def renew!(config)
      return if !Omni::MetaPageSubscriber.instagram_login?(config) || message_channel(config)

      token = config.credentials['access_token']
      answer = HTTParty.get(URL, query: { grant_type: 'ig_refresh_token', access_token: token }, **Omni::MetaReplyDelivery::TIMEOUTS)
      return refused!(config, answer) unless answer.success?

      config.with_lock do
        # An admin may have typed a new one meanwhile.
        next unless config.credentials['access_token'] == token

        config.credentials = config.credentials.merge('access_token' => answer['access_token'])
        config.update!(token_expires_at: answer['expires_in'].to_i.seconds.from_now)
      end
    end

    # A token younger than a day cannot be renewed yet; a dead one has to be replaced, and the bell says so.
    def refused!(config, answer)
      code = answer.parsed_response.is_a?(Hash) ? answer.parsed_response.dig('error', 'code') : nil
      Rails.logger.warn("[InstagramCommentToken] channel_config_id=#{config.id} code=#{code}")
      config.update!(connection_status: 'disconnected', last_error: 'meta_token_refused') if code == 190
    end
  end
end
