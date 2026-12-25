# frozen_string_literal: true

module Omni
  module Reports
    # Writes omni.conversation_report_metrics for the conversations marked in
    # omni.report_metrics_dirty, from ConversationMetrics.live_base_cte (the one
    # metrics definition). No waiting on row locks: the marks of a batch are removed only
    # when they were not set again while the batch was computed, so a change
    # that lands mid-batch is refreshed by the next run.
    class MetricsRefresher
      BATCH_SIZE = 2000
      COLUMNS = StoredMetrics::STORED_COLUMNS

      # Bounded by the marks present at the start (plus room for marks added meanwhile), so a
      # batch that cannot clear its marks can never loop forever.
      def self.drain!(account_id:, max_batches: nil)
        refresher = new(account_id: account_id)
        limit = max_batches || ((refresher.pending_count / BATCH_SIZE) + 2)
        batches = 0
        batches += 1 while batches < limit && refresher.refresh_batch!.positive?
        batches
      end

      # Bulk load (an import, a restore, a new account with history): writes the stored rows
      # of every conversation directly, without marking and unmarking each one. Marks set
      # meanwhile stay and are handled by the next refresh.
      def self.rebuild!(account_id:)
        refresher = new(account_id: account_id)
        last_id = 0
        loop do
          ids = refresher.next_ids(after: last_id)
          break if ids.empty?

          ActiveRecord::Base.transaction { refresher.store!(ids) }
          last_id = ids.last
        end
      end

      def next_ids(after:)
        connection.select_values(sanitize([<<~SQL.squish, @account_id, after, BATCH_SIZE])).map(&:to_i)
          SELECT id FROM public.conversations WHERE account_id = ? AND id > ? ORDER BY id LIMIT ?
        SQL
      end

      def store!(ids)
        upsert_metrics!(ids)
      end

      def pending_count
        connection.select_value(
          sanitize(['SELECT COUNT(*) FROM omni.report_metrics_dirty WHERE account_id = ?', @account_id])
        ).to_i
      end

      def initialize(account_id:)
        @account_id = account_id
      end

      # Returns the number of marked conversations handled.
      def refresh_batch!
        marks = connection.select_rows(sanitize([<<~SQL.squish, @account_id, BATCH_SIZE]))
          SELECT conversation_id, marked_at::text FROM omni.report_metrics_dirty
          WHERE account_id = ? ORDER BY marked_at LIMIT ?
        SQL
        return 0 if marks.empty?

        ActiveRecord::Base.transaction do
          ids = marks.map { |row| row.first.to_i }
          upsert_metrics!(ids)
          drop_stale_rows!(ids)
          clear_marks!(marks)
        end
        marks.size
      end

      private

      # Events of a conversation never precede its creation, so the metric
      # CTEs need no lower bound beyond the conversation set itself; the
      # (account, conversation) indexes make a batch a set of index lookups.
      def upsert_metrics!(ids)
        cte_sql, binds = ConversationMetrics.live_base_cte(
          account_id: @account_id, start_utc: Time.at(0).utc, end_utc: 1.day.from_now,
          conv_clauses: ['c.id IN (?)'], conv_binds: [ids]
        )
        written = COLUMNS + StoredMetrics::LOCAL_COLUMNS + StoredMetrics::OPERATIONAL_COLUMNS
        updates = (written + ['refreshed_at']).map { |col| "#{col} = EXCLUDED.#{col}" }.join(', ')
        connection.execute(sanitize([<<~SQL, *binds]))
          #{cte_sql}
          INSERT INTO omni.conversation_report_metrics (id, #{written.join(', ')}, refreshed_at)
          SELECT b.conversation_id, #{COLUMNS.map { |col| "b.#{col}" }.join(', ')},
                 #{StoredMetrics.local_enqueue_sql('b.latest_enqueued_at', 'ib.timezone')},
                 qe_op.operational_at_enqueue, NOW()
          FROM base b
          LEFT JOIN public.inboxes ib ON ib.id = b.inbox_id AND ib.account_id = b.account_id
          LEFT JOIN omni.queue_entries qe_op ON qe_op.id = b.latest_queue_entry_id
          ON CONFLICT (id) DO UPDATE SET #{updates}
        SQL
      end

      # A conversation that no longer exists loses its stored row.
      def drop_stale_rows!(ids)
        connection.execute(sanitize([<<~SQL.squish, @account_id, ids]))
          DELETE FROM omni.conversation_report_metrics m
          WHERE m.account_id = ? AND m.id IN (?)
            AND NOT EXISTS (SELECT 1 FROM public.conversations p WHERE p.id = m.id)
        SQL
      end

      # marked_at travels as text with full microsecond precision: a Ruby Time round trip
      # drops the microseconds and no mark would ever match (the drain then never ends).
      #
      # Review of phases 4-6, Must fix 4: the triggers upsert marks inside application
      # transactions, so a plain DELETE of the batch could hold one mark and wait for
      # another that the application holds while it waits for ours (deadlock; PostgreSQL
      # may abort the application's request). The marks are locked first in a fixed order
      # with SKIP LOCKED: the refresher never waits on a mark, and a skipped mark stays
      # for the next run (its conversation is still computed live until then).
      def clear_marks!(marks)
        values = marks.map { |id, marked_at| "(#{connection.quote(id.to_i)}, #{connection.quote(marked_at.to_s)})" }
        connection.execute(<<~SQL.squish)
          WITH done(conversation_id, marked_at) AS (VALUES #{values.join(', ')}),
          locked AS (
            SELECT d.conversation_id FROM omni.report_metrics_dirty d
            JOIN done ON d.conversation_id = done.conversation_id AND d.marked_at <= done.marked_at::timestamp
            ORDER BY d.conversation_id
            FOR UPDATE OF d SKIP LOCKED
          )
          DELETE FROM omni.report_metrics_dirty d USING locked WHERE d.conversation_id = locked.conversation_id
        SQL
      end

      def sanitize(args)
        ActiveRecord::Base.sanitize_sql_array(args)
      end

      def connection
        ActiveRecord::Base.connection
      end
    end
  end
end
