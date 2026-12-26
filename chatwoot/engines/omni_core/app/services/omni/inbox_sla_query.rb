# frozen_string_literal: true

module Omni
  # The inbox's filter and sort by SLA due time (part of Omni::InboxQueryService). Nothing while the switch is Off.
  module InboxSlaQuery
    private

    def sla_enabled?
      workspace_setting.sla_enabled
    end

    def apply_sla_filter(relation)
      return relation unless sla_enabled? && %w[late due_soon].include?(@params[:sla].to_s)

      clocks = Omni::SlaConversation.where(account_id: @account.id).public_send(@params[:sla].to_s)
      relation.where(id: clocks.select(:conversation_id))
    end

    # The same order as #sort_by_sla_due in two short walks down an index: first the running clocks by due time, then,
    # when they do not fill the page, the conversations without one. A sort of both together reads every conversation.
    def sla_page(filtered, after)
      rows = after&.without_clock? ? [] : read_sla_part(with_clock(filtered, after))
      return rows if rows.size >= per_page

      rest = after&.without_clock? ? after.narrow_without_clock(filtered) : filtered
      rows + read_sla_part(without_clock(rest), per_page - rows.size)
    end

    def read_sla_part(relation, count = per_page)
      relation.includes(Omni::InboxRows::PARTS).limit(count).to_a
    end

    def with_clock(filtered, after)
      convs = ::Conversation.arel_table
      clocks = Omni::SlaConversation.arel_table
      join = convs.join(clocks).on(clocks[:conversation_id].eq(convs[:id]).and(clocks[:account_id].eq(@account.id))).join_sources
      relation = filtered.joins(join).where(clocks[:due_at].not_eq(nil))
                         .order(clocks[:due_at].asc, convs[:created_at].asc, convs[:id].asc)
      after ? after.narrow_with_clock(relation) : relation
    end

    def without_clock(relation)
      convs = ::Conversation.arel_table
      running = Omni::SlaConversation.where(account_id: @account.id).where.not(due_at: nil)
                                     .where(Omni::SlaConversation.arel_table[:conversation_id].eq(convs[:id]))
      relation.where(running.arel.exists.not).order(convs[:created_at].asc, convs[:id].asc)
    end

    # Nearest due first, so the late ones lead; conversations without a running clock come last.
    def sort_by_sla_due(relation, convs)
      clocks = Omni::SlaConversation.arel_table
      join = convs.join(clocks, Arel::Nodes::OuterJoin).on(clocks[:conversation_id].eq(convs[:id])).join_sources
      relation.joins(join).order(clocks[:due_at].asc.nulls_last, convs[:created_at].asc, convs[:id].asc)
    end
  end
end
