# frozen_string_literal: true

module Omni
  # The owner's list of companies: counts and dates only, never what a customer or a member wrote
  # and never a member's name or address. One page at a time and a fixed number of queries.
  # Conversations and AI cost come from the stored daily counters (Omni::CompanyUsageRollupJob).
  class CompanyDirectory
    RECENT_DAYS = 30
    PER_PAGE = 25
    MAX_PER_PAGE = 100

    def initialize(owner:)
      @owner = owner
    end

    def page(query, page: 1, per_page: PER_PAGE)
      scope = matching(::Account.order(:id), query.to_s.strip.downcase)
      per = per_page.to_i.positive? ? [per_page.to_i, MAX_PER_PAGE].min : PER_PAGE
      number = [page.to_i, 1].max
      { workspaces: items(scope.limit(per).offset((number - 1) * per).to_a), total: scope.count, page: number, per_page: per }
    end

    def find(account_id)
      items(::Account.where(id: account_id).to_a).first
    end

    private

    def items(accounts)
      load_counts(accounts.map(&:id))
      accounts.map { |account| item(account) }
    end

    def matching(scope, query)
      return scope if query.empty?

      like = "%#{::Account.sanitize_sql_like(query)}%"
      scope.where('LOWER(accounts.name) LIKE ? OR CAST(accounts.id AS TEXT) = ?', like, query)
    end

    def load_counts(ids)
      @settings = Omni::WorkspaceSetting.where(account_id: ids).index_by(&:account_id)
      @licenses = Omni::License.where(account_id: ids).index_by(&:account_id)
      memberships = Omni::WorkspaceMembership.active.where(account_id: ids)
      @users = memberships.group(:account_id).count
      @admins = memberships.where(role: 'admin').group(:account_id).count
      @own = memberships.where(user_id: @owner.id).pluck(:account_id).to_set
      @channels = Omni::ChannelConfig.where(account_id: ids).group(:account_id).count
      @last_activity = last_activity(ids)
      load_usage(ids)
      @shared_app = Omni::MetaAppSecret.shared_account_ids.to_set
      @invitations = admin_invitations(ids)
    end

    def load_usage(ids)
      today = Time.now.utc.to_date
      usage = Omni::CompanyDailyUsage.where(account_id: ids)
      @recent = usage.where('day > ?', today - RECENT_DAYS).group(:account_id).sum(:conversations)
      @ai_cost = usage.where('day >= ?', today.beginning_of_month).group(:account_id).sum(:ai_cost_microcents)
      @ai_known = usage.where.not(ai_cost_microcents: nil).exists?
    end

    # The newest message date of each company: one row read from an index on (account_id, ...).
    def last_activity(ids)
      return {} if ids.empty?

      sql = ::Account.sanitize_sql([<<~SQL.squish, { ids: ids }])
        SELECT a.id, l.last_message_at FROM accounts a
        CROSS JOIN LATERAL (
          SELECT c.last_message_at FROM conversations c
          WHERE c.account_id = a.id ORDER BY c.last_message_at DESC NULLS LAST, c.display_id DESC LIMIT 1
        ) l
        WHERE a.id IN (:ids)
      SQL
      ::Account.connection.select_rows(sql, 'company activity').to_h
    end

    # Only the invitations the owner sent: the others are the company's own business.
    def admin_invitations(ids)
      Omni::Invitation.where(account_id: ids, role: 'admin', inviter_user_id: @owner.id).order(:last_sent_at).index_by(&:account_id)
    end

    def item(account)
      setting = @settings[account.id]
      license = @licenses[account.id]
      {
        id: account.id, name: account.name, status: account.status, member: @own.include?(account.id),
        logo_url: setting&.resolved_branding&.dig('workspace_logo_url'),
        website: setting&.resolved_branding&.dig('workspace_website'),
        users_count: @users.fetch(account.id, 0), admins_count: @admins.fetch(account.id, 0),
        channels_count: @channels.fetch(account.id, 0), conversations_30d: @recent.fetch(account.id, 0).to_i,
        last_activity_at: iso_time(@last_activity[account.id]),
        ai_cost_cents: @ai_known ? (@ai_cost.fetch(account.id, 0).to_i / 1_000_000.0).round : nil,
        limits: limits(license, setting), admin_invitation: invitation(account.id),
        shared_meta_app: @shared_app.include?(account.id)
      }
    end

    def iso_time(value)
      value && value.to_time.utc.iso8601
    end

    def limits(license, setting)
      zone = setting&.timezone.presence || Omni::WorkingHours.default_timezone
      { max_users: license&.max_users, max_channels: license&.max_channels, max_ai_cost_cents: license&.max_ai_cost_cents,
        ends_on: license&.ends_on(zone)&.iso8601 }
    end

    def invitation(account_id)
      found = @invitations[account_id]
      found && { name: found.full_name, email: found.email, status: found.status }
    end
  end
end
