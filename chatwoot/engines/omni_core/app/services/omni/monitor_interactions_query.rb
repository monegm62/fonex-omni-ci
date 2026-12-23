# frozen_string_literal: true

module Omni
  # Paginated, pure-Arel query for Realtime Monitor Tab 3 — Interactions [37] (🟠 2, 🟠 3, 🟠 4).
  class MonitorInteractionsQuery
    P = Omni::MonitorStatusPredicates
    MAX_PER_PAGE = 50
    DEFAULT_PER_PAGE = 25

    def initialize(account:, user:, role:, params: {}, now: Time.current)
      @account = account
      @user = user
      @role = role.to_s
      @params = params || {}
      @now = now
      @day_start = P.workspace_day_start(@account, now: @now)
      @visibility = Omni::WorkgroupVisibilityScope.new(account: @account, user: @user, role: @role)
      @serializer = Omni::MonitorInteractionSerializer.new(account: @account, user: @user)
    end

    def execute
      rel = apply_filters(base_relation)
      total = rel.count
      page = [@params[:page].to_i, 1].max
      per_page = (@params[:per_page].presence || DEFAULT_PER_PAGE).to_i.clamp(1, MAX_PER_PAGE)
      records = apply_sort(rel)
                .includes(:contact, :assignee, :team, :taggings, inbox: :channel)
                .offset((page - 1) * per_page).limit(per_page).to_a

      {
        interactions: @serializer.serialize_batch(records),
        meta: {
          total: total, page: page, per_page: per_page,
          computed_at: @now.iso8601, filtered_by_assigned: @visibility.restricted?
        }
      }
    end

    def accessible_conversation!(conversation_id)
      conv = ::Conversation.where(account_id: @account.id)
                           .includes(:contact, :assignee, :team, :taggings, inbox: :channel)
                           .find(conversation_id.to_i)
      return conv unless @visibility.restricted?

      wg_id = attributed_workgroup_id_for(conv)
      unless wg_id && @visibility.visible_workgroup_ids.include?(wg_id)
        raise Omni::InboxActionService::ForbiddenError, 'Conversation is outside your assigned workgroups'
      end

      conv
    end

    def serialize_single(conv)
      @serializer.serialize_batch([conv]).first
    end

    private

    def base_relation
      c = P.conv_table
      monitored = c[:status].in(P::LIVE_CHATWOOT_STATUSES).or(P.resolved_today_predicate(@day_start))
      rel = P.with_attribution_joins(::Conversation.where(account_id: @account.id).where(monitored))
      return rel unless @visibility.restricted?

      ids = @visibility.visible_workgroup_ids
      ids.empty? ? rel.none : rel.where(P.effective_workgroup_id_node.in(ids))
    end

    def apply_filters(rel)
      rel = apply_media_and_channel(rel)
      rel = apply_workgroup_and_member(rel)
      rel = apply_status_and_label(rel)
      apply_customer_search(rel)
    end

    def apply_media_and_channel(rel)
      if @params[:media_kind].present?
        inbox_ids = Omni::ChannelConfig.for_account(@account.id).where(channel_kind: @params[:media_kind].to_s).select(:inbox_id)
        rel = rel.where(inbox_id: inbox_ids)
      end
      if @params[:channel_id].present?
        cfg = Omni::ChannelConfig.find_by(account_id: @account.id, id: @params[:channel_id].to_i)
        rel = rel.where(inbox_id: cfg ? cfg.inbox_id : @params[:channel_id].to_i)
      end
      rel
    end

    def apply_workgroup_and_member(rel)
      rel = rel.where(P.effective_workgroup_id_node.eq(@params[:workgroup_id].to_i)) if @params[:workgroup_id].present?
      rel = rel.where(assignee_id: @params[:assignee_id].to_i) if @params[:assignee_id].present?
      rel
    end

    def apply_status_and_label(rel)
      if @params[:status].present?
        pred = P.predicate_for_status(@params[:status], @day_start)
        rel = pred ? rel.where(pred) : rel.none
      end
      if @params[:label].present? && @params[:label].to_s != 'all'
        tag_ids = ::ActsAsTaggableOn::Tag.where(name: @params[:label].to_s).select(:id)
        conv_ids = ::ActsAsTaggableOn::Tagging.where(
          taggable_type: 'Conversation', context: 'labels', tag_id: tag_ids
        ).select(:taggable_id)
        rel = rel.where(id: conv_ids)
      end
      rel
    end

    def apply_customer_search(rel)
      query = @params[:q].to_s.strip
      return rel if query.blank?

      pattern = "%#{ActiveRecord::Base.sanitize_sql_like(query)}%"
      contacts = ::Contact.arel_table
      cond = contacts[:name].matches(pattern).or(contacts[:email].matches(pattern)).or(contacts[:phone_number].matches(pattern))
      matched = rel.where(contact_id: ::Contact.where(account_id: @account.id).where(cond).select(:id))
      query.match?(/\A\d+\z/) ? matched.or(rel.where(display_id: query.to_i)) : matched
    end

    def apply_sort(rel)
      c = P.conv_table
      col = @params[:sort_by].to_s == 'created_at' ? c[:created_at] : c[:last_activity_at]
      dir = @params[:sort_dir].to_s.downcase == 'asc' ? :asc : :desc
      rel.order(col.public_send(dir), c[:id].public_send(dir))
    end

    def attributed_workgroup_id_for(conv)
      active_entry = Omni::QueueEntry.for_account(@account.id).where(conversation_id: conv.id).active.first
      return active_entry.workgroup_id if active_entry
      return nil unless conv.team_id

      Omni::Workgroup.for_account(@account.id).find_by(chatwoot_team_id: conv.team_id)&.id
    end
  end
end
