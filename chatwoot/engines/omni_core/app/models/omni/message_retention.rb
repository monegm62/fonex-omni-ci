# frozen_string_literal: true

module Omni
  # How long a company keeps its messages. A longer time counts at once; a shorter one after a week, in which it can
  # be taken back. The rest of the row is the place of the nightly clean-up (Omni::MessageCleanup).
  class MessageRetention < ApplicationRecord
    self.table_name = 'omni.message_retentions'

    NO_LIMIT = 0
    CHOICES = [3, 6, 12, 24, 36, 60, NO_LIMIT].freeze
    TIME_TO_TAKE_BACK = 7.days
    COUNT_COUNTS_FOR = 36.hours

    belongs_to :account, class_name: '::Account'

    validates :months, inclusion: { in: CHOICES }
    validates :pending_months, inclusion: { in: CHOICES }, allow_nil: true

    def self.for_account(account_id)
      find_by(account_id: account_id) || create_or_find_by!(account_id: account_id)
    end

    def self.longer?(one, other)
      rank = ->(months) { months == NO_LIMIT ? Float::INFINITY : months }
      rank.call(one) > rank.call(other)
    end

    def current_months(now = Time.current)
      pending_months && pending_at <= now ? pending_months : months
    end

    def waiting?(now = Time.current)
      pending_months.present? && pending_at > now
    end

    def waiting_time
      { pending_months: (pending_months if waiting?), pending_at: (pending_at.iso8601 if waiting?) }
    end

    # Does the number of the last count say what would go now? Not after a change of the time, not while the next walk
    # runs, and not when it is older than a night and a half.
    def fresh_count?
      found_at.present? && found_at > COUNT_COUNTS_FOR.ago && walked_night == walk_night && !walk_deletes && walk_months == current_months
    end

    # Messages before this moment go. nil: no limit.
    def cutoff(now = Time.current, months: current_months(now))
      now - months.months unless months == NO_LIMIT
    end

    def change!(wanted, actor:, request: nil)
      with_lock do
        now = Time.current
        present = current_months(now)
        shorter = self.class.longer?(present, wanted)
        next if wanted == present && !waiting?(now)

        update!(months: shorter ? present : wanted, pending_months: (wanted if shorter),
                pending_at: (now + TIME_TO_TAKE_BACK if shorter), changed_by_user_id: actor.id)
        audit!('changed', actor, request, from_months: present, to_months: wanted, starts_at: (pending_at || now).iso8601)
      end
    end

    # The week is over: nothing to take back.
    def take_back!(actor:, request: nil)
      with_lock do
        next false unless waiting?

        given_up = pending_months
        update!(pending_months: nil, pending_at: nil, changed_by_user_id: actor.id)
        audit!('taken_back', actor, request, from_months: given_up, to_months: months)
        true
      end
    end

    private

    def audit!(action, actor, request, **metadata)
      Omni::AuditLog.record!(action: "message_retention.#{action}", actor_user_id: actor.id, account_id: account_id,
                             target_type: 'Account', target_id: account_id, metadata: metadata, request: request)
    end
  end
end
