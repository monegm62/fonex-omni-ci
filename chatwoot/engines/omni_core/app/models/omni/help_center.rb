# frozen_string_literal: true

module Omni
  # The public help page of a workspace: Off until an Admin turns it on.
  class HelpCenter < ApplicationRecord
    self.table_name = 'omni.help_centers'

    SLUG = /\A[a-z0-9][a-z0-9-]{1,38}[a-z0-9]\z/

    before_validation do
      self.slug = slug.to_s.strip.downcase.presence
      self.title = title.to_s.strip.presence
    end

    validates :slug, format: { with: SLUG }, uniqueness: true, allow_nil: true
    validates :slug, presence: true, if: :enabled?
    validates :title, length: { maximum: 120 }

    def self.for(account_id)
      find_or_initialize_by(account_id: account_id)
    end

    def path
      "/help/#{slug}" if enabled?
    end
  end
end
