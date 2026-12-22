# frozen_string_literal: true

module Omni
  # Keeps omni.conversation_report_metrics up to date (see MetricsRefresher).
  # Reports stay exact without it; it only keeps them fast.
  class ReportMetricsRefreshJob < ApplicationJob
    queue_as :monitors_live

    MAX_BATCHES_PER_ACCOUNT = 25

    def perform
      account_ids = ActiveRecord::Base.connection.select_values(
        'SELECT DISTINCT account_id FROM omni.report_metrics_dirty'
      )
      account_ids.each do |account_id|
        Omni::Reports::MetricsRefresher.drain!(account_id: account_id.to_i, max_batches: MAX_BATCHES_PER_ACCOUNT)
      end
    end
  end
end
