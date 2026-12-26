# frozen_string_literal: true

module Omni
  class CommentRuleSendJob < ApplicationJob
    queue_as :default

    def perform(run_id)
      run = Omni::CommentRuleRun.find_by(id: run_id)
      Omni::CommentRules::Sender.new(run).call if run
    end
  end
end
