# frozen_string_literal: true

module Omni
  module Reports
    class ScopeContext
      include ScopeCatalogMetadata
      include ScopeAgents
      attr_reader :account, :user, :role, :timezone, :restricted_workgroup_ids, :setting

      def initialize(account:, user:, role:)
        @account = account
        @user = user
        @role = role.to_s
        @setting = Omni::WorkspaceSetting.find_by(account_id: account.id)
        @timezone = resolve_timezone(@setting&.timezone)
        @restricted_workgroup_ids = compute_restricted_workgroups
      end

      def restricted?
        !@restricted_workgroup_ids.nil?
      end

      def tz_info
        @tz_info ||= TZInfo::Timezone.get(@timezone)
      end

      def restricted_agent_ids
        return nil unless restricted?

        @restricted_agent_ids ||= if @restricted_workgroup_ids.empty?
                                    []
                                  else
                                    Omni::WorkgroupMember.where(workgroup_id: @restricted_workgroup_ids)
                                                         .distinct.pluck(:user_id)
                                  end
      end

      def today_local
        tz_info.now.to_date
      end

      def day_range_utc(date_str = nil)
        local_date = parse_date(date_str) || today_local
        [local_midnight_utc(local_date), local_midnight_utc(local_date + 1.day), local_date]
      end

      def date_range_utc(from_str = nil, to_str = nil, default_days: 7, max_days: nil)
        to_date = parse_date(to_str) || today_local
        from_date = parse_date(from_str) || (to_date - (default_days - 1).days)
        from_date = to_date if from_date > to_date
        from_date = to_date - (max_days - 1).days if max_days && (to_date - from_date).to_i >= max_days
        [local_midnight_utc(from_date), local_midnight_utc(to_date + 1.day), from_date, to_date]
      end

      def local_midnight_utc(local_date)
        Omni::Shift.safe_local_to_utc(tz_info, local_date, 0, 0)
      end

      # Requested ids may be a comma-separated list (C1 multi-select
      # filter pills); the restricted scope always intersects with it.
      def append_workgroup_scope(clauses, binds, column_sql, requested_wg_id: nil)
        if restricted?
          ids = intersect_ids(@restricted_workgroup_ids, requested_wg_id)
          append_in_clause(clauses, binds, column_sql, ids)
        elsif requested_wg_id.present?
          append_requested_ids(clauses, binds, column_sql, requested_wg_id)
        end
      end

      def append_agent_scope(clauses, binds, column_sql, requested_agent_id: nil)
        if restricted?
          ids = intersect_ids(restricted_agent_ids, requested_agent_id)
          append_in_clause(clauses, binds, column_sql, ids)
        elsif requested_agent_id.present?
          append_requested_ids(clauses, binds, column_sql, requested_agent_id)
        end
      end

      # Report queries are big aggregates over a bounded window. Measured on
      # the CI runner (Historical, 200k conversations): JIT compilation took
      # 104 ms of a 620 ms plan and never pays back at this size, and the
      # default 4 MB work_mem sent every DISTINCT ON sort to disk. Both
      # settings are local to the short transaction around the query.
      # Parallel workers are off too (CI run 50332049286): on the runner the
      # Text Search workers finished in 16 ms but Gather returned at 245 ms,
      # and a report query never reads more than its window of rows.
      REPORT_QUERY_SETTINGS = ['SET LOCAL jit = off', "SET LOCAL work_mem = '32MB'", 'SET LOCAL max_parallel_workers_per_gather = 0'].freeze

      def exec_query(sql, binds = [])
        sanitized = ActiveRecord::Base.sanitize_sql_array([sql, *binds])
        connection = ActiveRecord::Base.connection
        connection.transaction do
          REPORT_QUERY_SETTINGS.each { |setting| connection.execute(setting) }
          connection.exec_query(sanitized)
        end
      end

      def catalog_options
        inboxes = scoped_inboxes
        {
          timezone: @timezone,
          restricted_scope: restricted?,
          sales_api_key_prefix: @setting&.sales_api_key_prefix,
          workgroups: scoped_workgroups.map { |wg| { id: wg.id, name: wg.name } },
          channels: inboxes.map { |inbox| { id: inbox.id, name: inbox.name, platform: inbox.channel_type } },
          platforms: inboxes.map(&:channel_type).compact.uniq.sort,
          agents: scoped_agents.map { |usr| { id: usr.id, name: usr.name, email: usr.email } },
          labels: scoped_labels.map { |lbl| { id: lbl.id, title: lbl.title, color: lbl.color } },
          dissatisfaction_reasons: dissatisfaction_reasons,
          sales_types: sales_metadata_values('type'),
          sales_root_causes: sales_metadata_values('root_cause'),
          sales_lead_scores: sales_metadata_values('lead_score')
        }.merge(@setting&.sla_enabled ? { sla_enabled: true } : {})
      end

      private

      def scoped_workgroups
        scope = Omni::Workgroup.for_account(@account.id).order(:name)
        restricted? ? scope.where(id: @restricted_workgroup_ids) : scope
      end

      def scoped_inboxes
        scope = ::Inbox.where(account_id: @account.id).order(:name).select(:id, :name, :channel_type)
        return scope unless restricted?
        return scope.none if @restricted_workgroup_ids.empty?

        rule_inbox_ids = Omni::RoutingRule.for_account(@account.id)
                                          .where(workgroup_id: @restricted_workgroup_ids).pluck(:inbox_id)
        team_ids = Omni::Workgroup.for_account(@account.id)
                                  .where(id: @restricted_workgroup_ids).pluck(:chatwoot_team_id).compact
        conv_inbox_ids = if team_ids.empty?
                           []
                         else
                           ::Conversation.where(account_id: @account.id, team_id: team_ids).distinct.pluck(:inbox_id)
                         end
        scope.where(id: (rule_inbox_ids + conv_inbox_ids).uniq)
      end

      def scoped_agents
        member_ids = Omni::WorkspaceMembership.where(account_id: @account.id).pluck(:user_id)
        member_ids &= restricted_agent_ids if restricted?
        ::User.where(id: member_ids).order(:name).select(:id, :name, :email)
      end

      def scoped_labels
        ::Label.where(account_id: @account.id).order(:title).select(:id, :title, :color)
      end

      def intersect_ids(allowed_ids, requested_id)
        return allowed_ids if requested_id.blank?

        allowed_ids & parse_id_list(requested_id)
      end

      def parse_id_list(raw)
        raw.to_s.split(',').map { |part| part.strip.to_i }
      end

      def append_requested_ids(clauses, binds, column_sql, raw)
        ids = parse_id_list(raw)
        if ids.one?
          clauses << "#{column_sql} = ?"
          binds << ids.first
        else
          clauses << "#{column_sql} IN (?)"
          binds << ids
        end
      end

      def append_in_clause(clauses, binds, column_sql, ids)
        if ids.empty?
          clauses << '1 = 0'
        else
          clauses << "#{column_sql} IN (?)"
          binds << ids
        end
      end

      def resolve_timezone(raw)
        tz = raw.to_s.strip
        return Omni::WorkingHours.default_timezone if tz.blank?

        TZInfo::Timezone.get(tz)
        tz
      rescue TZInfo::InvalidTimezoneIdentifier
        Omni::WorkingHours.default_timezone
      end

      def compute_restricted_workgroups
        return nil unless @role == 'supervisor'
        return nil unless @setting&.filter_by_assigned_workgroup == true

        Omni::WorkgroupMember
          .joins(:workgroup)
          .where(user_id: @user.id, Omni::Workgroup.table_name => { account_id: @account.id })
          .pluck(:workgroup_id)
      end

      def parse_date(str)
        return nil if str.blank?

        Date.iso8601(str.to_s.strip)
      rescue ArgumentError
        nil
      end
    end
  end
end
