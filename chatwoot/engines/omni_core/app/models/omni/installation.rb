# frozen_string_literal: true

module Omni
  # The installation: one row. Its owner creates and suspends workspaces and sees none of their data
  # (ADR 0012). Only the installation controller and the health and maintenance answers look at this.
  class Installation < ApplicationRecord
    self.table_name = 'omni.installation'

    belongs_to :owner, class_name: '::User', foreign_key: :owner_user_id, optional: true, inverse_of: false

    def self.current
      first || create_or_find_by!(singleton: true)
    end

    def self.owner?(user)
      user.present? && where(owner_user_id: user.id).exists?
    end

    # Without this no message is ever deleted because of its age.
    def self.message_cleanup_on?
      where.not(message_cleanup_on_at: nil).exists?
    end

    # Shown to signed-in people before and during it; gone once it is over. It locks nobody out.
    def maintenance
      return unless maintenance_starts_at && maintenance_ends_at&.future?

      { starts_at: maintenance_starts_at.iso8601, ends_at: maintenance_ends_at.iso8601, message: maintenance_message.to_s }
    end
  end
end
