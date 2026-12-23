# frozen_string_literal: true

module Omni
  # Pure-Arel filtering, quick-filter presets, saved-filter intersection (🟡 8),
  # and unified visibility scoping for Omni::Ticket lists and exports.
  class TicketQueryService
    QUICK_FILTERS = %w[my_assigned unassigned open urgent overdue].freeze
    SORTABLE_COLUMNS = {
      'created_at' => :created_at,
      'updated_at' => :updated_at,
      'ticket_number' => :ticket_number,
      'priority' => :priority,
      'status' => :status,
      'due_at' => :due_at
    }.freeze

    def initialize(account:, user:, role:, params: {})
      @account = account
      @user = user
      @role = role.to_s
      @params = params.respond_to?(:to_unsafe_h) ? params.to_unsafe_h.symbolize_keys : params.to_h.symbolize_keys
    end

    def visible_relation
      base = Omni::Ticket.for_account(@account.id)
      return base if Omni::Rbac.at_least?(@role, 'admin')

      if Omni::Rbac.at_least?(@role, 'supervisor')
        return base unless visibility_scope.restricted?

        return restricted_supervisor_scope(base)
      end

      return collaborator_scope(base) if @role == 'collaborator'

      agent_scope(base)
    end

    def filtered_relation
      effective = effective_filter_params
      rel = visible_relation
      rel = apply_quick_filter(rel, effective[:quick_filter])
      rel = apply_exact_filters(rel, effective)
      rel = apply_boolean_filters(rel, effective)
      rel = apply_due_range(rel, effective)
      rel = apply_search(rel, effective[:q])
      apply_sort(rel, effective)
    end

    private

    def visibility_scope
      @visibility_scope ||= Omni::WorkgroupVisibilityScope.new(account: @account, user: @user, role: @role)
    end

    def restricted_supervisor_scope(base)
      wg_ids = visibility_scope.visible_workgroup_ids
      tbl = Omni::Ticket.arel_table
      cond = tbl[:assignee_id].eq(@user.id).or(tbl[:created_by_user_id].eq(@user.id))
      cond = cond.or(tbl[:workgroup_id].in(wg_ids)) if wg_ids.any?
      conv_cond = tbl[:conversation_id].not_eq(nil).and(tbl[:conversation_id].in(accessible_conversation_ids.arel))
      base.where(cond.or(conv_cond))
    end

    def agent_scope(base)
      tbl = Omni::Ticket.arel_table
      conv_cond = tbl[:conversation_id].not_eq(nil).and(tbl[:conversation_id].in(accessible_conversation_ids.arel))
      cond = conv_cond.or(tbl[:assignee_id].eq(@user.id)).or(tbl[:created_by_user_id].eq(@user.id))
      base.where(cond)
    end

    def collaborator_scope(base)
      wg_ids = Omni::WorkgroupMember.joins(:workgroup)
                                    .where(user_id: @user.id, Omni::Workgroup.table_name => { account_id: @account.id })
                                    .pluck(:workgroup_id)
      tbl = Omni::Ticket.arel_table
      cond = tbl[:created_by_user_id].eq(@user.id)
      cond = cond.or(tbl[:workgroup_id].in(wg_ids)) if wg_ids.any?
      conv_cond = tbl[:conversation_id].not_eq(nil).and(tbl[:conversation_id].in(accessible_conversation_ids.arel))
      base.where(cond.or(conv_cond))
    end

    def accessible_conversation_ids
      Omni::InboxQueryService.new(account: @account, user: @user, role: @role).accessible_relation.select(:id)
    end

    # Saved filter parameters stack ON TOP OF `visible_relation` (intersection; never widens scope — 🟡 8).
    def effective_filter_params
      saved_id = @params[:saved_filter_id].presence
      return @params if saved_id.blank?

      saved = Omni::TicketSavedFilter.visible_to(@account.id, @user.id).find_by(id: saved_id.to_i)
      return @params unless saved

      saved.filters.symbolize_keys.merge(@params.except(:saved_filter_id).compact_blank)
    end

    def apply_quick_filter(rel, preset)
      case preset.to_s
      when 'my_assigned' then rel.where(assignee_id: @user.id)
      when 'unassigned' then rel.where(assignee_id: nil)
      when 'open' then rel.where(status: 'open')
      when 'urgent' then rel.where(priority: 'urgent')
      when 'overdue' then apply_overdue_predicate(rel)
      else rel
      end
    end

    # Canonical Overdue definition (🟡 8): due_at < now AND status NOT IN ('resolved', 'closed').
    def apply_overdue_predicate(rel)
      tbl = Omni::Ticket.arel_table
      rel.where(tbl[:due_at].lt(Time.current)).where.not(status: %w[resolved closed])
    end

    def apply_exact_filters(rel, filter_params)
      %i[contact_id conversation_id status priority ticket_type workgroup_id assignee_id inbox_id].each do |key|
        rel = rel.where(key => filter_params[key]) if filter_params[key].present?
      end
      rel
    end

    def apply_boolean_filters(rel, filter_params)
      bool = ActiveModel::Type::Boolean.new
      rel = rel.where(assignee_id: nil) if bool.cast(filter_params[:unassigned])
      rel = rel.where(assignee_id: @user.id) if bool.cast(filter_params[:assigned_to_me])
      rel = apply_overdue_predicate(rel) if bool.cast(filter_params[:overdue])
      rel
    end

    def apply_due_range(rel, filter_params)
      tbl = Omni::Ticket.arel_table
      if filter_params[:due_from].present?
        from_t = Time.zone.parse(filter_params[:due_from].to_s)
        rel = rel.where(tbl[:due_at].gteq(from_t)) if from_t
      end
      if filter_params[:due_to].present?
        to_t = Time.zone.parse(filter_params[:due_to].to_s)
        rel = rel.where(tbl[:due_at].lteq(to_t)) if to_t
      end
      rel
    end

    def apply_search(rel, raw_query)
      term = raw_query.to_s.strip
      return rel if term.blank?

      tbl = Omni::Ticket.arel_table
      pattern = "%#{ActiveRecord::Base.sanitize_sql_like(term)}%"
      predicate = tbl[:subject].matches(pattern)

      num = term.delete_prefix('#').delete_prefix('TKT-').delete_prefix('tkt-')
      predicate = predicate.or(tbl[:ticket_number].eq(num.to_i)) if /\A\d+\z/.match?(num)

      contact_ids = ::Contact.where(account_id: @account.id)
                             .where(::Contact.arel_table[:name].matches(pattern))
                             .select(:id)
      rel.where(predicate.or(tbl[:contact_id].in(contact_ids.arel)))
    end

    def apply_sort(rel, filter_params)
      col = SORTABLE_COLUMNS.fetch(filter_params[:sort_by].to_s, :created_at)
      dir = filter_params[:sort_dir].to_s.downcase == 'asc' ? :asc : :desc
      tbl = Omni::Ticket.arel_table
      order_node = dir == :asc ? tbl[col].asc : tbl[col].desc
      order_node = Arel::Nodes::NullsLast.new(order_node) if col == :due_at
      rel.reorder(order_node, tbl[:id].desc)
    end
  end
end
