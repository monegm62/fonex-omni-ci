# frozen_string_literal: true

module Omni
  class Engine < ::Rails::Engine
    isolate_namespace Omni

    config.generators do |g|
      g.test_framework :rspec
      g.assets false
      g.helper false
    end

    initializer 'omni_core.append_migrations' do |app|
      unless app.root.to_s.match?(root.to_s)
        config.paths['db/migrate'].expanded.each do |expanded_path|
          app.config.paths['db/migrate'] << expanded_path
        end
      end
    end

    initializer 'omni_core.webhook_body_limit' do |app|
      app.middleware.use Omni::WebhookBodyLimitMiddleware
    end

    config.to_prepare do
      if Rails.root.join('app/models/conversation.rb').exist? &&
         !::Conversation.include?(Omni::ConversationRoutingConcern)
        ::Conversation.include(Omni::ConversationRoutingConcern)
      end
      if Rails.root.join('app/models/message.rb').exist? && !::Message.include?(Omni::MessageAiHookConcern)
        ::Message.include(Omni::MessageAiHookConcern)
      end
      Omni::CronSchedule.register!
    rescue ActiveRecord::NoDatabaseError, ActiveRecord::StatementInvalid, NameError
      nil
    end

    config.after_initialize do
      Omni::OidcConfig.validate!
      Omni::SecretBox.validate!
      Omni::ServiceToken.validate!
      Omni::RackAttack.install!
    end
  end
end
