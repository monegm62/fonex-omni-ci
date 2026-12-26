# frozen_string_literal: true

module Omni
  # The numbers beside the scopes of the inbox. What everybody with the same view of the company shares is kept
  # for a few seconds; a person's own numbers are always counted for that person.
  class InboxScopeCounts
    KEEP = 5.seconds
    OWN = %i[my_assigned my_snoozed my_resolved].freeze
    SHARED = %i[all all_assigned all_snoozed unassigned all_resolved with_bot].freeze

    # Many conversations changed at once: what was counted before is not used again.
    def self.forget!(account_id)
      ::Redis::Alfred.setex(round_key(account_id), SecureRandom.hex(4), KEEP * 2)
    end

    def self.round_key(account_id) = "omni:inbox_counts_round:#{account_id}"

    # view: a text that is equal only for people who see the same conversations. nil: nobody else does.
    def initialize(relation, account_id:, user:, view:)
      @account_id = account_id
      @relation = relation.unscope(:select, :order)
      @user = user
      @view = view
    end

    # [counts, when the shared ones were counted (microseconds)]
    def call
      # First, as close as possible to the time the list says it was read.
      own = count_own
      shared, at = @view ? kept : [count_shared, now]
      [shared.merge(own), at]
    end

    private

    def now = Omni::InboxRows.micros(Time.current)

    def kept
      key = "omni:inbox_counts:#{Digest::SHA256.hexdigest([@view, ::Redis::Alfred.get(self.class.round_key(@account_id))].join('|'))}"
      found = ::Redis::Alfred.get(key)
      return JSON.parse(found).then { |row| [row['counts'].symbolize_keys, row['at']] } if found

      at = now
      counts = count_shared
      ::Redis::Alfred.setex(key, { counts: counts, at: at }.to_json, KEEP)
      [counts, at]
    end

    def table = ::Conversation.arel_table
    def status(name) = table[:status].eq(::Conversation.statuses[name])

    def count_shared
      with_agent = table[:assignee_id].not_eq(nil)
      nobody = table[:assignee_id].eq(nil).and(table[:assignee_agent_bot_id].eq(nil))
      pick(@relation, SHARED, [nil, status(:open).and(with_agent), status(:snoozed), status(:open).and(nobody), status(:resolved),
                               status(:pending).or(table[:assignee_agent_bot_id].not_eq(nil))])
    end

    def count_own
      pick(@relation.where(assignee_id: @user.id), OWN, [status(:open), status(:snoozed), status(:resolved)])
    end

    def pick(relation, names, conditions)
      columns = conditions.map do |condition|
        Arel::Nodes::Count.new([condition ? Arel::Nodes::Case.new.when(condition).then(1) : Arel.star])
      end
      names.zip(relation.pick(*columns).map(&:to_i)).to_h
    end
  end
end
