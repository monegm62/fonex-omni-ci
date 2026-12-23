# frozen_string_literal: true

module Omni
  # "Has this workspace any Collaborator?", asked on every ActionCable broadcast, remembered for a
  # few seconds in Redis (shared by web and Sidekiq). Only CollaboratorCable may rely on it:
  # permission checks read the database. Every doubt answers yes, which only costs the query.
  module CollaboratorPresence
    TTL = 5

    module_function

    def key(account_id)
      "omni:collaborators:#{account_id}"
    end

    def collaborators?(account_id)
      cached = ::Redis::Alfred.get(key(account_id))
      return cached == '1' if cached

      found = Omni::WorkspaceMembership.collaborator_users(account_id).exists?
      # nx: never overwrite the mark of a change that committed while we were reading.
      ::Redis::Alfred.set(key(account_id), found ? '1' : '0', nx: true, ex: TTL)
      found
    rescue StandardError => e
      # Also a pool timeout; a database error raises again in the query that follows.
      Rails.logger.warn("[Omni::CollaboratorPresence] read failed: #{e.class}")
      true
    end

    def mark!(account_id)
      ::Redis::Alfred.set(key(account_id), '1', ex: TTL)
    rescue StandardError => e
      Rails.logger.warn("[Omni::CollaboratorPresence] mark failed: #{e.class}")
    end
  end
end
