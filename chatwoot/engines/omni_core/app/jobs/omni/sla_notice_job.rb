# frozen_string_literal: true

module Omni
  class SlaNoticeJob < ApplicationJob
    queue_as :monitors_live

    def perform(target_id, level)
      target = Omni::SlaTarget.find_by(id: target_id)
      Omni::Sla::Notice.new(target, level).deliver if target
    end
  end
end
