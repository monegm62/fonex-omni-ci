# frozen_string_literal: true

module Omni
  module Sla
    # Marks what became due soon or late. Claims rows under a lock, so a second run finds nothing.
    module Sweep
      BATCH = 500
      MAX_BATCHES = 40

      module_function

      # A suspended company's clocks wait: they are settled without notices when it comes back.
      def run(now: Time.current)
        claimed = %w[late warning].flat_map { |level| claim_all(level, now) { |due| active_only(due) } }
        claimed.each { |id, level, _| Omni::SlaNoticeJob.perform_later(id, level) }
        claimed.map(&:last).uniq.each do |account_id|
          Omni::MonitorSnapshotPublisher.notify!(account_id: account_id, reason: 'sla.changed')
        end
      end

      def active_only(relation)
        relation.where.not(account_id: ::Account.where.not(status: :active).select(:id))
      end

      def settle_silently(account_id, now: Time.current)
        %w[late warning].each { |level| claim_all(level, now) { |due| due.where(account_id: account_id) } }
      end

      # Both read only the due part of a partial index, however many clocks are open.
      def late_relation(now)
        Omni::SlaTarget.where(state: 'running', breached_at: nil).where(Omni::SlaTarget.arel_table[:due_at].lteq(now))
                       .order(:due_at).limit(BATCH)
      end

      def warning_relation(now)
        table = Omni::SlaTarget.arel_table
        Omni::SlaTarget.where(state: 'running', breached_at: nil, warned_at: nil)
                       .where(table[:warn_at].lteq(now)).where(table[:due_at].gt(now)).order(:warn_at).limit(BATCH)
      end

      # Batch after batch, until one comes back short. The block narrows down whose clocks.
      def claim_all(level, now, &)
        claimed = []
        MAX_BATCHES.times do
          rows = claim_batch(level, now, &)
          claimed.concat(rows)
          break if rows.size < BATCH
        end
        claimed
      end

      # A claimed row stops being due in the same transaction, and a second run skips the locked ones.
      def claim_batch(level, now)
        Omni::SlaTarget.transaction do
          due = yield(level == 'late' ? late_relation(now) : warning_relation(now))
          rows = due.lock('FOR UPDATE SKIP LOCKED').pluck(:id, :account_id)
          claim(rows.map(&:first), level, now)
          rows.map { |id, account_id| [id, level, account_id] }
        end
      end

      def claim(ids, level, now)
        scope = Omni::SlaTarget.where(id: ids)
        return scope.update_all(warned_at: now, updated_at: now) if level == 'warning'

        scope.update_all([<<~SQL.squish, now])
          breached_at = due_at, settled_at = due_at, updated_at = ?,
          user_id = COALESCE(user_id, (SELECT c.assignee_id FROM conversations c WHERE c.id = omni.sla_targets.conversation_id))
        SQL
      end
    end
  end
end
