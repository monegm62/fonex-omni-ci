# frozen_string_literal: true

module Omni
  # A CSAT survey whose message was deleted after its time. Reports::CsatSurveysSent counts it as if it were there.
  class PastSurvey < ApplicationRecord
    self.table_name = 'omni.past_surveys'
    self.primary_key = 'message_id'

    COLUMNS = %w[account_id inbox_id conversation_id created_at].freeze

    def self.keep!(message_ids)
      connection.execute(<<~SQL.squish)
        INSERT INTO omni.past_surveys (message_id, #{COLUMNS.join(', ')})
        #{::Message.unscoped.input_csat.where(id: message_ids).select(:id, *COLUMNS).to_sql}
        ON CONFLICT DO NOTHING
      SQL
    end
  end
end
