# frozen_string_literal: true

module Omni
  # Phase 11 B4: filters, paginates, and batch-serializes workspace audit logs
  # (Admin only, zero N+1 actor lookup).
  class AuditLogQueryService
    DEFAULT_PER_PAGE = 20
    MAX_PER_PAGE = 100

    def initialize(account:, params: {})
      @account = account
      @params = params
    end

    def filtered_relation
      rel = Omni::AuditLog.where(account_id: @account&.id).recent
      rel = rel.alerts if @params[:alerts].present?
      rel = apply_action_filter(rel)
      rel = apply_actor_filter(rel)
      apply_date_filters(rel)
    end

    def paginate
      rel = filtered_relation
      if @params[:limit].present? && @params[:page].blank? && @params[:per_page].blank?
        limit = @params[:limit].to_i.clamp(1, 200)
        rows = rel.limit(limit).to_a
        return { audit_logs: serialize_rows(rows), total: rows.size, page: 1, per_page: limit, actions: distinct_actions }
      end

      page = [@params.fetch(:page, 1).to_i, 1].max
      per_page = @params.fetch(:per_page, DEFAULT_PER_PAGE).to_i.clamp(1, MAX_PER_PAGE)
      total = rel.count
      rows = rel.offset((page - 1) * per_page).limit(per_page).to_a

      {
        audit_logs: serialize_rows(rows),
        total: total,
        page: page,
        per_page: per_page,
        timezone: workspace_timezone,
        actions: distinct_actions
      }
    end

    def serialize_rows(rows)
      actor_ids = rows.filter_map(&:actor_user_id).uniq
      users_by_id = actor_ids.any? ? ::User.where(id: actor_ids).index_by(&:id) : {}
      names = Omni::Privacy::AuditNames.new(@account, rows)

      rows.map do |log|
        user = log.actor_user_id ? users_by_id[log.actor_user_id] : nil
        {
          id: log.id,
          action: log.action,
          actor_user_id: log.actor_user_id,
          actor_name: user&.name || log.metadata['actor_name'],
          actor_email: user&.email,
          target_type: log.target_type,
          target_id: log.target_id,
          metadata: names.metadata(log),
          ip_address: log.ip_address,
          user_agent: log.user_agent,
          created_at: log.created_at.iso8601
        }
      end
    end

    private

    def distinct_actions
      Omni::AuditLog.where(account_id: @account&.id).distinct.order(:action).pluck(:action)
    end

    def apply_action_filter(rel)
      action = @params[:action_name].presence || @params[:action_type].presence
      action = @params[:filter_action].presence if action.blank?
      return rel if action.blank?

      # "privacy.*": every action of one kind.
      kind = action.to_s.strip[/\A([a-z_]+\.)\*\z/, 1]
      return rel.where('action LIKE ?', "#{Omni::AuditLog.sanitize_sql_like(kind)}%") if kind

      rel.where(action: action.to_s.strip)
    end

    def apply_actor_filter(rel)
      actor_id = @params[:actor_id].presence
      return rel.where(actor_user_id: actor_id.to_i) if actor_id

      actor_q = @params[:actor].to_s.strip
      return rel if actor_q.blank?
      return rel.where(actor_user_id: actor_q.to_i) if /\A\d+\z/.match?(actor_q)

      pattern = "%#{::User.sanitize_sql_like(actor_q.downcase)}%"
      matching_ids = ::User.where(
        ::User.arel_table[:name].lower.matches(pattern).or(::User.arel_table[:email].lower.matches(pattern))
      ).pluck(:id)
      return rel.none if matching_ids.empty?

      rel.where(actor_user_id: matching_ids)
    end

    def apply_date_filters(rel)
      tbl = Omni::AuditLog.arel_table
      if (from_ts = parse_time(@params[:from], end_of_day: false))
        rel = rel.where(tbl[:created_at].gteq(from_ts))
      end
      if (to_ts = parse_time(@params[:to], end_of_day: true))
        rel = rel.where(tbl[:created_at].lteq(to_ts))
      end
      rel
    end

    def workspace_timezone
      @workspace_timezone ||= Omni::WorkspaceSetting.find_by(account_id: @account&.id)&.timezone.presence ||
                              Omni::WorkingHours.default_timezone
    end

    def parse_time(raw, end_of_day:)
      str = raw.to_s.strip
      return nil if str.blank?

      tz = TZInfo::Timezone.get(workspace_timezone)
      if /\A\d{4}-\d{2}-\d{2}\z/.match?(str)
        day = Date.iso8601(str)
        utc = if end_of_day
                Omni::Shift.safe_local_to_utc(tz, day, 23, 59, 59, pick: :last) + 0.999999
              else
                Omni::Shift.safe_local_to_utc(tz, day, 0, 0, 0, pick: :first)
              end
        return utc
      end

      Time.zone.parse(str)
    rescue ArgumentError, TZInfo::InvalidTimezoneIdentifier
      nil
    end
  end
end
