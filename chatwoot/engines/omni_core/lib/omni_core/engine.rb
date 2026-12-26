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
      Omni::Patch.prepend!(ActionCable::Connection::TaggedLoggerProxy, Omni::CableLogFilter)
    end

    config.to_prepare { Omni::Patch.prepend!(::ChatwootHub.singleton_class, Omni::NoOutsideHub) }

    # Collaborators never receive inbox-wide ActionCable payloads.
    config.to_prepare { Omni::CollaboratorCable.install! }
    config.to_prepare { Omni::MentionNotice.install! }
    config.to_prepare { Omni::Csat::Hooks.install! }
    config.to_prepare { Omni::Catalogue::Hooks.install! }
    # Before CompanySilence, which has to stay the first to see an event.
    config.to_prepare { Omni::LiveInbox.install! }
    config.to_prepare { Omni::CompanySilence.install! }
    config.to_prepare { Omni::WebhookEventsConcern.install! }
    config.to_prepare { Omni::Privacy::Guards.install! }

    # Old identities of merged contacts lead to the one that stayed.
    config.to_prepare do
      if Rails.root.join('app/builders/contact_inbox_with_contact_builder.rb').exist?
        Omni::Patch.prepend!(::ContactInboxWithContactBuilder, Omni::MergedContactIdentity)
        Omni::Patch.prepend!(::ContactMergeAction, Omni::MergeLinksFollow)
      end
    end

    config.to_prepare do
      if Rails.root.join('app/models/conversation.rb').exist?
        [Omni::ConversationRoutingConcern, Omni::ConversationAdReferralConcern].each do |concern|
          ::Conversation.include(concern) unless ::Conversation.include?(concern)
        end
      end
      Omni::MessageHooks.install! if Rails.root.join('app/models/message.rb').exist?
      if Rails.root.join('app/models/contact.rb').exist? && !::Contact.include?(Omni::ContactForgetConcern)
        ::Contact.include(Omni::ContactForgetConcern)
      end
      # These jobs carry message bodies (or the changes to them): their arguments (text, file URLs)
      # stay out of the log.
      [::ActionCableBroadcastJob, ::EventDispatcherJob, ::HookJob, ::WebhookJob, ::AgentBots::WebhookJob,
       ::Avatar::AvatarFromGravatarJob].each { |job| job.log_arguments = false }
      Omni::WebhookJobs.prepare!
      Omni::Sla.install!
      Omni::CronSchedule.register!
    rescue ActiveRecord::NoDatabaseError, ActiveRecord::StatementInvalid => e
      # Before the database is made. Anything else, a missing Chatwoot class too, must stop the start.
      Rails.logger&.warn("[Omni] start-up steps left out: #{e.class}")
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
