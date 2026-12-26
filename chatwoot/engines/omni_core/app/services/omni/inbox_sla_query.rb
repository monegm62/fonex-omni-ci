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

    # Nearest due first, so the late ones lead; conversations without a running clock come last.
    def sort_by_sla_due(relation, convs)
      clocks = Omni::SlaConversation.arel_table
      join = convs.join(clocks, Arel::Nodes::OuterJoin).on(clocks[:conversation_id].eq(convs[:id])).join_sources
      relation.joins(join).order(clocks[:due_at].asc.nulls_last, convs[:created_at].asc, convs[:id].asc)
    end
  end
end
