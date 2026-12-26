# frozen_string_literal: true

module Omni
  # Tells the workspace's webhooks what happened to this record, once its transaction is stored.
  module WebhookEventsConcern
    extend ActiveSupport::Concern

    included do
      # A transaction can save a record twice, and after it only the last save's changes are left.
      after_save { (@omni_changed_columns ||= Set.new).merge(saved_changes.keys) }
      after_rollback { @omni_changed_columns = nil }
      after_create_commit { omni_take_changed_columns.then { Omni::PublicApi::Events.created(self) } }
      after_update_commit { Omni::PublicApi::Events.updated(self, omni_take_changed_columns) }
    end

    def self.install!
      [::Conversation, ::Message, ::Contact, ::CsatSurveyResponse, Omni::Ticket].each do |model|
        model.include(self) unless model.include?(self)
      end
    end

    private

    def omni_take_changed_columns
      @omni_changed_columns.to_a.tap { @omni_changed_columns = nil }
    end
  end
end
