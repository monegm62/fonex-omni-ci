# frozen_string_literal: true

module Omni
  # A copy of an answer written outside this product (Omni::PersonElsewhere). A failure never blocks the message.
  module MessageAnsweredElsewhereConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_answered_elsewhere
    end

    private

    def omni_answered_elsewhere
      Omni::PersonElsewhere.record!(self)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageAnsweredElsewhereConcern] not recorded message_id=#{id} error=#{e.class}")
    end
  end
end
