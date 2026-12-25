# frozen_string_literal: true

module Omni
  class HelpVote < ApplicationRecord
    self.table_name = 'omni.help_votes'

    MAX_COMMENT = 1000
  end
end
