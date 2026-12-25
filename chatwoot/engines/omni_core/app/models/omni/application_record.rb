# frozen_string_literal: true

module Omni
  class ApplicationRecord < ActiveRecord::Base
    self.abstract_class = true
  end
end
