# frozen_string_literal: true

module Omni
  # Prepended to Message: runs after Chatwoot's own steps, so a message that reopens is timed on the open conversation.
  module MessageSlaConcern
    private

    def execute_after_create_commit_callbacks
      super
      Omni::Sla.on_message(self)
    end
  end
end
