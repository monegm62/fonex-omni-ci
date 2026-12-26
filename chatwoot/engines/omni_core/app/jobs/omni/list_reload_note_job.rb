# frozen_string_literal: true

module Omni
  # Asks people to read their list again after a change no single event can describe: their rights, or many
  # conversations at once. It says nothing else. One note, however many changes came before it.
  class ListReloadNoteJob < ApplicationJob
    queue_as :critical

    WAIT = 1.second
    # Longer than the job can wait: a lost job must not silence the next note for ever.
    REMEMBER = 1.minute

    def self.key(account_id, user_id) = "omni:list_reload:#{account_id}:#{user_id || 'all'}"

    # user_id nil: everybody of the company.
    def self.request(account_id, user_id = nil)
      return unless ::Redis::Alfred.set(key(account_id, user_id), 1, nx: true, ex: REMEMBER)

      set(wait: WAIT).perform_later(account_id, user_id)
    end

    def perform(account_id, user_id)
      # First, so that a change from here on asks for its own note.
      ::Redis::Alfred.delete(self.class.key(account_id, user_id))
      Omni::InboxScopeCounts.forget!(account_id)
      people = ::User.where(id: ::AccountUser.where(account_id: account_id).select(:user_id))
      people = people.where(id: user_id) if user_id
      tokens = people.pluck(:pubsub_token)
      ::ActionCableBroadcastJob.perform_now(tokens, Omni::CollaboratorCable::EVENT, { account_id: account_id }) if tokens.any?
    end
  end
end
