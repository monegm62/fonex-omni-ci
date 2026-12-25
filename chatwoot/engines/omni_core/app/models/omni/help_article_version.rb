# frozen_string_literal: true

module Omni
  class HelpArticleVersion < ApplicationRecord
    self.table_name = 'omni.help_article_versions'

    belongs_to :user, class_name: '::User', optional: true
  end
end
