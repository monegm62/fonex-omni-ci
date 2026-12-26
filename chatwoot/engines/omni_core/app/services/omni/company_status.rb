# frozen_string_literal: true

module Omni
  # A company is active, suspended or closed (owner decision 2026-12-25), kept in Account.status, so
  # the message paths check it on the record they already loaded.
  #
  #   suspended: customers' messages are still stored; nobody answers, and nothing runs or is sent.
  #   closed:    their messages are refused and not stored. Stored data stays.
  class CompanyStatus
    class Refused < StandardError; end

    # Closing is the second stage: a company is suspended first.
    MOVES = { 'active' => %w[suspended], 'suspended' => %w[active closed], 'closed' => %w[active suspended] }.freeze
    ACTIONS = { 'active' => 'workspace.reactivated', 'suspended' => 'workspace.suspended', 'closed' => 'workspace.closed' }.freeze
    # A message can be in the middle of being stored while the owner reactivates: route once more.
    LATE_ARRIVALS = 1.minute
    CACHE_TTL = 1.day

    class << self
      # Read on every inbound message, so it comes from Redis: written again on every change
      # (Omni::CompanySilence), filled from the database only when it is missing.
      def state(account_id)
        key = cache_key(account_id)
        Redis::Alfred.get(key) || ::Account.where(id: account_id).pick(:status).tap do |status|
          # nx: a change written meanwhile is newer than what was just read.
          Redis::Alfred.set(key, status, nx: true, ex: CACHE_TTL.to_i) if status
        end
      rescue Redis::BaseError
        ::Account.where(id: account_id).pick(:status)
      end

      # A value that cannot be written must not leave the old one behind for a day.
      def write_cache!(account)
        Redis::Alfred.set(cache_key(account.id), account.status, ex: CACHE_TTL.to_i)
      rescue Redis::BaseError
        forget_cache(account.id)
      end

      def forget_cache(account_id)
        Redis::Alfred.delete(cache_key(account_id))
      rescue Redis::BaseError
        Omni::CompanyStateCacheJob.set(wait: 10.seconds).perform_later(account_id)
      end

      # When the company last came back: quiet time before it is not held against anyone.
      def resumed_at(account_id)
        changes(account_id).where(action: ACTIONS.fetch('active')).maximum(:created_at)
      end

      def closed_at?(account_id, time)
        return false unless time

        changes(account_id).where(created_at: ..time).order(:created_at, :id).last&.action == ACTIONS.fetch('closed')
      end

      def active?(account_id)
        !%w[suspended closed].include?(state(account_id))
      end

      def closed?(account_id)
        state(account_id) == 'closed'
      end

      private

      def changes(account_id)
        Omni::AuditLog.where(account_id: account_id, action: ACTIONS.values)
      end

      def cache_key(account_id)
        "omni:company_state:#{account_id}"
      end
    end

    def initialize(account:, actor:, request: nil)
      @account = account
      @actor = actor
      @request = request
    end

    def change!(to)
      from = nil
      ActiveRecord::Base.transaction do
        @account.lock!('FOR NO KEY UPDATE')
        from = @account.status
        next if from == to
        raise Refused unless MOVES.fetch(from).include?(to)

        ensure_licence! if from == 'closed'
        # Before anyone can see the company as active: the sweep would send every late notice.
        Omni::Sla::Sweep.settle_silently(@account.id) if to == 'active'
        @account.update!(status: to)
        audit!(from, to)
      end
      # Also on a repeated step: the first may have failed half way.
      self.class.write_cache!(@account)
      announce!(to)
    end

    private

    # A closed company gave its places in the licence back.
    def ensure_licence!
      refused = Omni::InstallationLicence.refusal_to_reopen(@account.id)
      raise Omni::InvitationError, refused if refused
    end

    def announce!(to)
      stop_running_work! unless to == 'active'
      reason = to == 'active' ? 'reactivated' : 'suspended'
      Omni::WorkspaceMembership.active.where(account_id: @account.id).pluck(:user_id).each do |user_id|
        Omni::AccessInvalidation.publish!(account_id: @account.id, user_id: user_id, reason: reason)
      end
      return close_live_connections! unless to == 'active'

      Omni::ReactivationJob.perform_later(@account.id)
      Omni::ReactivationJob.set(wait: LATE_ARRIVALS).perform_later(@account.id)
    end

    # Any message on this stream makes RoomChannel close the connection; reconnecting is refused.
    def close_live_connections!
      users = ::AccountUser.where(account_id: @account.id).pluck(:user_id) |
              Omni::WorkspaceMembership.where(account_id: @account.id).pluck(:user_id)
      users.each do |user_id|
        ActionCable.server.broadcast(::RoomChannel.account_user_stream(@account.id, user_id), { event: 'account.suspended' })
      end
    end

    # A campaign waits for a person to resume it: a list must not go out days late by itself.
    def stop_running_work!
      campaigns = Omni::Campaign.for_account(@account.id)
      # A list waiting for the daily limit would otherwise resume by itself.
      waiting = campaigns.where(status: 'paused', pause_reason: 'daily_limit')
      campaigns.where(status: %w[running scheduled]).or(waiting).find_each do |campaign|
        Omni::CampaignOutcomeService.pause_campaign!(campaign, 'workspace_suspended')
      end
      Omni::AgentState.for_account(@account.id).where(state: %w[ready not_ready]).includes(:user).find_each do |state|
        service = Omni::AgentStateService.new(account: @account)
        service.transition!(user: state.user, state: 'offline', source: 'workspace_suspended', changed_by: @actor)
      end
    end

    def audit!(from, to)
      Omni::AuditLog.record!(action: ACTIONS.fetch(to), actor_user_id: @actor.id, account_id: @account.id, target_type: 'Account',
                             target_id: @account.id, metadata: { from: from, to: to }, request: @request)
    end
  end
end
