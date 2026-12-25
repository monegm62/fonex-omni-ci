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

    # A voice note's transcript comes back under this name: keep it out of the request log.
    initializer 'omni_core.filter_transcript' do |app|
      app.config.filter_parameters += [:transcript_text]
    end

    # The invitation link page sends the link's token and the person's new password (Phase 11 S2).
    # The app's own list covers both today. Stated here, so they stay out of the log if it changes.
    initializer 'omni_core.filter_invitation_secrets' do |app|
      app.config.filter_parameters += [/\Atoken\z/, /\Apassword\z/]
    end

    # PUT /campaign-opt-outs carries a customer's number. Anchored, so phone_number_id stays readable.
    initializer 'omni_core.filter_phone_number' do |app|
      app.config.filter_parameters += [/\Aphone_number\z/]
    end

    initializer 'omni_core.webhook_body_limit' do |app|
      app.middleware.use Omni::WebhookBodyLimitMiddleware
    end

    config.to_prepare { ::ChatwootHub.singleton_class.prepend(Omni::NoOutsideHub) }

    # Collaborators never receive inbox-wide ActionCable payloads.
    config.to_prepare { Omni::CollaboratorCable.install! }
    config.to_prepare { Omni::MentionNotice.install! }
    config.to_prepare { Omni::Csat::Hooks.install! }

    # Old identities of merged contacts lead to the one that stayed.
    config.to_prepare do
      if Rails.root.join('app/builders/contact_inbox_with_contact_builder.rb').exist?
        ::ContactInboxWithContactBuilder.prepend(Omni::MergedContactIdentity)
        ::ContactMergeAction.prepend(Omni::MergeLinksFollow)
      end
    end

    config.to_prepare do
      if Rails.root.join('app/models/conversation.rb').exist?
        [Omni::ConversationRoutingConcern, Omni::ConversationAdReferralConcern].each do |concern|
          ::Conversation.include(concern) unless ::Conversation.include?(concern)
        end
      end
      if Rails.root.join('app/models/message.rb').exist?
        [Omni::MessageBatchDeliveryConcern, Omni::MessageReopenConcern].each { |concern| ::Message.prepend(concern) }
        # after_commit callbacks run last-included first (load_defaults 7.0): campaign reply stays after the
        # AI and voice note concerns here, so it has run before either of them can queue an AI reply.
        [Omni::MessageAiHookConcern, Omni::MessageVoiceNoteConcern, Omni::MessageCampaignReplyConcern,
         Omni::MessageCampaignOptOutConcern, Omni::MessageCampaignUnblockConcern,
         Omni::MessageSentimentConcern, Omni::MessageChannelHealthConcern, Omni::MessageAdReferralConcern].each do |concern|
          ::Message.include(concern) unless ::Message.include?(concern)
        end
      end
      if Rails.root.join('app/models/contact.rb').exist? && !::Contact.include?(Omni::ContactForgetConcern)
        ::Contact.include(Omni::ContactForgetConcern)
      end
      # These jobs carry message bodies (or the changes to them): their arguments (text, file URLs)
      # stay out of the log.
      [::ActionCableBroadcastJob, ::EventDispatcherJob, ::HookJob, ::WebhookJob].each { |job| job.log_arguments = false }
      # What a channel's webhook brought in: the customer's messages, numbers and names.
      [::Webhooks::FacebookDeliveryJob, ::Webhooks::FacebookEventsJob, ::Webhooks::InstagramEventsJob,
       ::Webhooks::LineEventsJob, ::Webhooks::SmsEventsJob, ::Webhooks::TelegramEventsJob, ::Webhooks::TiktokEventsJob,
       ::Webhooks::TwilioDeliveryStatusJob, ::Webhooks::TwilioEventsJob, ::Webhooks::WhatsappEventsJob,
       ::Omni::MetaCommentIngestJob].each { |job| job.log_arguments = false }
      Omni::Sla.install!
      Omni::CronSchedule.register!
    rescue ActiveRecord::NoDatabaseError, ActiveRecord::StatementInvalid, NameError
      nil
    end

    config.after_initialize do
      Omni::ProductionSecrets.validate!
      Omni::OidcConfig.validate!
      Omni::SecretBox.validate!
      Omni::ServiceToken.validate!
      Omni::RackAttack.install!
    end
  end
end
