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

    # The text of the licence names the customer.
    initializer 'omni_core.filter_licence' do |app|
      app.config.filter_parameters += [/\Alicence\z/]
    end

    # What people write and who they are. Anchored, so ids and settings stay readable in the log.
    initializer 'omni_core.filter_customer_data' do |app|
      app.config.filter_parameters += [
        /\A(?:content|body|body_html|body_params|header_params|text|message|messaging|entry|subject|note|comment|summary)\z/,
        /\A(?:title|description|description_html|name|full_name|contact_name|email|to_email|cc_emails|bcc_emails|phone|wa_id|q)\z/,
        # A sender, but also the first day of a report: a plain date stays.
        lambda do |key, value|
          value.replace('[FILTERED]') if key == 'from' && value.is_a?(String) && !/\A\d{4}-\d{2}-\d{2}(?:T[\w:.%+-]*)?\z/.match?(value)
        end
      ]
    end

    initializer 'omni_core.webhook_body_limit' do |app|
      app.middleware.use Omni::WebhookBodyLimitMiddleware
    end

    initializer 'omni_core.cable_log' do
      ActionCable::Connection::TaggedLoggerProxy.prepend(Omni::CableLogFilter)
    end

    config.to_prepare { ::ChatwootHub.singleton_class.prepend(Omni::NoOutsideHub) }

    # Collaborators never receive inbox-wide ActionCable payloads.
    config.to_prepare { Omni::CollaboratorCable.install! }
    config.to_prepare { Omni::MentionNotice.install! }
    config.to_prepare { Omni::Csat::Hooks.install! }
    config.to_prepare { Omni::Catalogue::Hooks.install! }
    config.to_prepare { Omni::CompanySilence.install! }
    config.to_prepare { Omni::WebhookEventsConcern.install! }
    config.to_prepare { Omni::Privacy::Guards.install! }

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
         Omni::MessageSentimentConcern, Omni::MessageChannelHealthConcern, Omni::MessageAdReferralConcern,
         Omni::MessageAnsweredElsewhereConcern].each do |concern|
          ::Message.include(concern) unless ::Message.include?(concern)
        end
      end
      if Rails.root.join('app/models/contact.rb').exist? && !::Contact.include?(Omni::ContactForgetConcern)
        ::Contact.include(Omni::ContactForgetConcern)
      end
      # These jobs carry message bodies (or the changes to them): their arguments (text, file URLs)
      # stay out of the log.
      [::ActionCableBroadcastJob, ::EventDispatcherJob, ::HookJob, ::WebhookJob].each { |job| job.log_arguments = false }
      Omni::WebhookJobs.prepare!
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
      Omni::HelpRackAttack.register!
      Omni::InstallationThrottle.register!
      Omni::LicenceCheckJob.at_start
    end
  end
end
