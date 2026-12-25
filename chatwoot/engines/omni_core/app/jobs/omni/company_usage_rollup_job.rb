# frozen_string_literal: true

module Omni
  # Stores each company's conversations and AI cost per UTC day, in one batch: no message ever
  # writes a counter, so nothing waits on a shared row. Recounting a day gives the same answer,
  # so a missed or repeated run costs nothing. Today and yesterday each time; further back only
  # after a stop, at most the 31 days the list shows.
  class CompanyUsageRollupJob < ApplicationJob
    queue_as :low

    KEEP_DAYS = 31

    def perform
      today = Time.now.utc.to_date
      last = Omni::CompanyDailyUsage.maximum(:day) || (today - KEEP_DAYS)
      first = last.clamp(today - KEEP_DAYS, today - 1)
      ai = ai_readable?
      (first..today).each { |day| roll_up(day, ai) }
    end

    private

    def roll_up(day, with_ai)
      from = day.in_time_zone('UTC')
      sql = ::Account.sanitize_sql([<<~SQL.squish, { day: day, from: from, to: from + 1.day, statuses: ::Conversation.statuses.values }])
        INSERT INTO omni.company_daily_usage (account_id, day, conversations, ai_cost_microcents)
        SELECT a.id, :day, c.total, #{with_ai ? 'r.spent' : 'NULL'}
        FROM accounts a
        CROSS JOIN LATERAL (
          SELECT COUNT(*) AS total FROM conversations c
          WHERE c.account_id = a.id AND c.status IN (:statuses) AND c.created_at >= :from AND c.created_at < :to
        ) c
        #{ai_join if with_ai}
        ON CONFLICT (account_id, day)
        DO UPDATE SET conversations = EXCLUDED.conversations, ai_cost_microcents = EXCLUDED.ai_cost_microcents
      SQL
      ::Account.connection.execute(sql)
    end

    def ai_join
      <<~SQL.squish
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(cost_microcents), 0) AS spent FROM omni_ai.ai_runs r
          WHERE r.account_id = a.id AND r.started_at >= :from AND r.started_at < :to
        ) r
      SQL
    end

    # omni-ai's runs live in its own schema of the same database; it may be absent or not granted.
    def ai_readable?
      connection = ::Account.connection
      return false unless connection.select_value("SELECT to_regclass('omni_ai.ai_runs')")

      connection.select_value("SELECT has_table_privilege('omni_ai.ai_runs', 'SELECT') AND has_schema_privilege('omni_ai', 'USAGE')")
    end
  end
end
