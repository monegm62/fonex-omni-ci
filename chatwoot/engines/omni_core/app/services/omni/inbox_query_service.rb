# frozen_string_literal: true

module Omni
  # Builds paginated, permission-scoped Unified Inbox queries on Chatwoot's
  # Conversations::PermissionFilterService using pure Arel AST nodes (zero raw SQL, 🟡 9).
  class InboxQueryService
    include Omni::InboxSlaQuery

    MAX_PER_PAGE = 50
    DEFAULT_PER_PAGE = 25

    def initialize(account:, user:, role:, params: {})
      @account = account
      @user = user
      @role = role.to_s
      @params = params || {}
    end

    def execute
      listed_us = Omni::InboxRows.micros(Time.current)
      base = permitted_base_scope
      return next_page(base, listed_us) if @params[:after].present?

      # Counts use the same history window as the list: without it every list
      # request scanned the account's whole history (old-phases review 2).
      filtered = apply_filters(base)
      total = filtered.count
      window = apply_history_window(base)
      counts, counted_us = Omni::InboxScopeCounts.new(window, account_id: @account.id, user: @user, view: shared_view).call
      page = [@params[:page].to_i, 1].max
      records = read_page(filtered, skip: (page - 1) * per_page)

      {
        conversations: records,
        meta: build_meta(total: total, page: page, per_page: per_page, counts: counts).merge(listed_us: listed_us, counted_us: counted_us)
      }
    end

    def accessible_relation
      permitted_base_scope
    end

    def list_relation
      apply_sort(apply_filters(permitted_base_scope))
    end

    private

    # The rows after the last one the screen has. The numbers came with the first page and follow the live events.
    def next_page(base, listed_us)
      records = read_page(apply_filters(base), after: Omni::InboxCursor.new(@params[:after]))
      { conversations: records, meta: { per_page: per_page, scope: effective_scope, listed_us: listed_us } }
    end

    def read_page(filtered, after: nil, skip: 0)
      return sla_page(filtered, after) if sort == 'sla_due' && skip.zero?

      rows = apply_sort(filtered)
      rows = after.narrow(rows, sort) if after
      rows.includes(Omni::InboxRows::PARTS).offset(skip).limit(per_page).to_a
    end

    def per_page
      (@params[:per_page].presence || DEFAULT_PER_PAGE).to_i.clamp(1, MAX_PER_PAGE)
    end

    def workspace_setting
      @workspace_setting ||= Omni::WorkspaceSetting.find_by(account_id: @account.id) ||
                             Omni::WorkspaceSetting.new(account_id: @account.id)
    end

    def visibility_scope
      @visibility_scope ||= Omni::WorkgroupVisibilityScope.new(account: @account, user: @user, role: @role)
    end

    def permitted_base_scope
      base = ::Conversation.where(account_id: @account.id)
      permitted = ::Conversations::PermissionFilterService.new(base, @user, @account).perform
      return collaborator_scope(permitted) if @role == 'collaborator'
      return permitted unless visibility_scope.restricted?

      team_ids = Omni::Workgroup.for_account(@account.id).where(id: visibility_scope.visible_workgroup_ids)
                                .where.not(chatwoot_team_id: nil).pluck(:chatwoot_team_id)
      permitted.where(team_id: team_ids).or(permitted.where(assignee_id: @user.id))
    end

    def collaborator_scope(permitted)
      team_ids = Omni::Workgroup.for_account(@account.id).joins(:workgroup_members)
                                .where(Omni::WorkgroupMember.table_name => { user_id: @user.id })
                                .where.not(chatwoot_team_id: nil).pluck(:chatwoot_team_id)
      team_ids.empty? ? permitted.none : permitted.where(team_id: team_ids)
    end

    def apply_filters(relation)
      filtered = apply_label_filter(apply_channel_filter(apply_scope_filter(apply_history_window(relation))))
      apply_sla_filter(apply_search_filter(Omni::AdReferral.narrow(filtered, @account.id, @params[:from_ads])))
    end

    def apply_history_window(relation)
      return relation if ActiveModel::Type::Boolean.new.cast(@params[:include_older])

      cutoff = history_cutoff_at
      return relation unless cutoff

      tbl = ::Conversation.arel_table
      relation.where(tbl[:last_activity_at].gteq(cutoff).or(tbl[:status].eq(::Conversation.statuses[:open])))
    end

    def history_cutoff_at
      history_minutes.positive? ? history_minutes.minutes.ago : nil
    end

    def history_minutes
      workspace_setting.resolved_livechat_settings[:livechat_history_duration_min].to_i
    end

    def apply_scope_filter(relation)
      case effective_scope
      when 'my_assigned' then relation.open.where(assignee_id: @user.id)
      when 'all_assigned' then relation.open.where.not(assignee_id: nil)
      when 'my_snoozed' then relation.snoozed.where(assignee_id: @user.id)
      when 'all_snoozed' then relation.snoozed
      when 'unassigned' then relation.open.where(assignee_id: nil, assignee_agent_bot_id: nil)
      when 'my_resolved' then relation.resolved.where(assignee_id: @user.id)
      when 'all_resolved' then relation.resolved
      when 'with_bot' then relation.where(status: :pending).or(relation.where.not(assignee_agent_bot_id: nil))
      else relation
      end
    end

    def effective_scope
      return 'with_bot' if @params[:mode].to_s == 'ai_desktop'

      raw = @params[:scope].to_s.presence
      if @role == 'collaborator'
        return %w[all all_assigned all_snoozed all_resolved unassigned with_bot].include?(raw) ? raw : 'all'
      end

      raw ||= 'my_assigned'
      return raw if workspace_setting.resolved_livechat_settings[:show_all_filters]

      %w[my_assigned my_snoozed my_resolved].include?(raw) ? raw : 'my_assigned'
    end

    def apply_channel_filter(relation)
      return relation if @params[:channel_id].blank?

      cfg = Omni::ChannelConfig.find_by(account_id: @account.id, id: @params[:channel_id].to_i)
      relation.where(inbox_id: cfg ? cfg.inbox_id : @params[:channel_id].to_i)
    end

    def apply_label_filter(relation)
      return relation if @params[:label].blank? || @params[:label].to_s == 'all'

      tag_ids = ::ActsAsTaggableOn::Tag.where(name: @params[:label].to_s).select(:id)
      conv_ids = ::ActsAsTaggableOn::Tagging.where(taggable_type: 'Conversation', context: 'labels', tag_id: tag_ids).select(:taggable_id)
      relation.where(id: conv_ids)
    end

    def apply_search_filter(relation)
      query = @params[:q].to_s.strip
      return relation if query.blank?

      pattern = "%#{ActiveRecord::Base.sanitize_sql_like(query)}%"
      c = ::Contact.arel_table
      cond = c[:name].matches(pattern).or(c[:email].matches(pattern)).or(c[:phone_number].matches(pattern))
      matched = relation.where(contact_id: ::Contact.where(account_id: @account.id).where(cond).select(:id))
      query.match?(/\A\d+\z/) ? matched.or(relation.where(display_id: query.to_i)) : matched
    end

    def sort
      wanted = @params[:sort].to_s
      wanted == 'sla_due' && !sla_enabled? ? '' : wanted
    end

    def apply_sort(relation)
      convs = ::Conversation.arel_table
      case sort
      when 'sla_due' then sort_by_sla_due(relation, convs)
      when 'newest_assigned' then relation.order(convs[:created_at].desc, convs[:id].desc)
      when 'latest_message' then relation.order(convs[:last_activity_at].desc, convs[:id].desc)
      when 'highest_priority'
        relation.order(convs[:priority].desc.nulls_last, convs[:last_activity_at].desc, convs[:id].desc)
      else relation.order(convs[:created_at].asc, convs[:id].asc)
      end
    end

    # Equal for people who see the same conversations. With a limit by workgroup everybody also sees their own.
    def shared_view
      return if @role == 'collaborator' || visibility_scope.restricted?

      admin = ::AccountUser.find_by(account_id: @account.id, user_id: @user.id)&.administrator?
      inboxes = admin ? 'all' : @user.inboxes.where(account_id: @account.id).pluck(:id).sort.join(',')
      window = ActiveModel::Type::Boolean.new.cast(@params[:include_older]) ? 0 : history_minutes
      [@account.id, inboxes, window].join('|')
    end

    def build_meta(total:, page:, per_page:, counts:)
      cfg = workspace_setting.resolved_livechat_settings
      {
        total: total, page: page, per_page: per_page, scope: effective_scope, scope_counts: counts,
        history_cutoff_at: history_cutoff_at&.iso8601, show_all_filters: cfg[:show_all_filters],
        show_metadata: cfg[:show_metadata], show_aggregated_sessions: cfg[:show_aggregated_sessions],
        filtered_by_assigned: visibility_scope.restricted?
      }.merge(sla_enabled? ? { sla_enabled: true } : {})
    end
  end
end
