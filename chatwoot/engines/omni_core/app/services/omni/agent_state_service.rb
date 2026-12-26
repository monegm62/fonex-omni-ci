# frozen_string_literal: true

module Omni
  class AgentStateService
    class TransitionError < StandardError; end

    DEFAULT_DISCONNECT_TIMEOUT = 60

    # The sweep runs every few seconds: one query says where there is something to do. Same rules as #sweep_disconnected!.
    def self.accounts_with_stale_agents(now: Time.current)
      timeout = "COALESCE(settings.agent_disconnect_timeout_sec, #{DEFAULT_DISCONNECT_TIMEOUT})"
      Omni::AgentState.where(state: %w[ready not_ready])
                      .joins('LEFT JOIN omni.workspace_settings settings ON settings.account_id = omni.agent_states.account_id')
                      .where("#{timeout} > 0")
                      .where("COALESCE(last_heartbeat_at, since) < ?::timestamp - make_interval(secs => #{timeout})", now)
                      .distinct.pluck(:account_id)
    end

    def initialize(account:)
      @account = account
    end

    def current_state(user:)
      Omni::AgentState.find_by(account_id: @account.id, user_id: user.id) ||
        Omni::AgentState.new(account: @account, user: user, state: 'offline', since: Time.current)
    end

    def transition!(user:, state:, not_ready_reason_id: nil, source: 'user', changed_by: nil, workgroup_readiness: nil,
                    routing_effects: true)
      next_state = state.to_s
      raise TransitionError, "Invalid agent state: #{next_state}" unless Omni::AgentState::STATES.include?(next_state)
      if next_state == 'ready' && Omni::WorkspaceMembership.collaborator?(@account.id, user.id)
        raise TransitionError, 'Collaborators cannot switch to Ready'
      end

      reason = resolve_not_ready_reason!(next_state, not_ready_reason_id)
      now = Time.current

      agent_state = persist_transition!(
        user: user, next_state: next_state, reason: reason, source: source, changed_by: changed_by, now: now
      )
      apply_workgroup_readiness!(user, workgroup_readiness) if workgroup_readiness.is_a?(Hash)

      broadcast_state_change(agent_state, reason, source)
      apply_routing_effects!(user, agent_state) if routing_effects
      agent_state
    end

    def heartbeat!(user:, now: Time.current)
      agent_state = Omni::AgentState.find_by(account_id: @account.id, user_id: user.id)
      return current_state(user: user) unless agent_state

      agent_state.update!(last_heartbeat_at: now) if %w[ready not_ready].include?(agent_state.state)
      agent_state
    end

    def sweep_disconnected!(now: Time.current)
      timeout_sec = disconnect_timeout_sec
      return 0 if timeout_sec <= 0

      cutoff = now - timeout_sec.seconds
      tbl = Omni::AgentState.arel_table
      last_seen = Arel::Nodes::NamedFunction.new('COALESCE', [tbl[:last_heartbeat_at], tbl[:since]])

      stale_states = Omni::AgentState
                     .for_account(@account.id)
                     .where(state: %w[ready not_ready])
                     .where(last_seen.lt(cutoff))
                     .includes(:user)

      # Two passes: every stale agent is marked Disconnected first, and only
      # then are their conversations released. Releasing inside the first
      # loop could hand a conversation to an agent who is stale too and is
      # swept a moment later, bouncing it from agent to agent.
      users = stale_states.map(&:user)
      users.each do |user|
        transition!(user: user, state: 'disconnected', source: 'disconnect_timeout', routing_effects: false)
      end
      engine = Omni::RoutingEngine.new(account: @account)
      users.each { |user| engine.release_agent_conversations!(user, reason: 'disconnected') }
      users.size
    end

    private

    # Ready: pull waiting conversations. Offline / Disconnected: give the
    # agent's open conversations back to their queue (field feedback A4).
    def apply_routing_effects!(user, agent_state)
      engine = Omni::RoutingEngine.new(account: @account)
      return engine.drain_for_agent!(user) if agent_state.ready?
      return unless %w[offline disconnected].include?(agent_state.state)

      engine.release_agent_conversations!(user, reason: agent_state.state)
    end

    def disconnect_timeout_sec
      setting = Omni::WorkspaceSetting.find_by(account_id: @account.id)
      setting ? setting.agent_disconnect_timeout_sec.to_i : DEFAULT_DISCONNECT_TIMEOUT
    end

    def resolve_not_ready_reason!(next_state, reason_id)
      return nil unless next_state == 'not_ready'

      reason = Omni::NotReadyReason.for_account(@account.id).find_by(id: reason_id)
      raise TransitionError, 'A valid not_ready_reason_id is required when switching to not_ready' unless reason

      reason
    end

    def persist_transition!(user:, next_state:, reason:, source:, changed_by:, now:)
      ActiveRecord::Base.transaction do
        record = Omni::AgentState.lock.find_or_initialize_by(account_id: @account.id, user_id: user.id)
        prev_state = record.persisted? ? record.state : nil
        close_open_logs!(user.id, now)

        record.assign_attributes(
          state: next_state,
          not_ready_reason: reason,
          since: now,
          last_heartbeat_at: %w[ready not_ready].include?(next_state) ? now : record.last_heartbeat_at,
          disconnected_at: next_state == 'disconnected' ? now : nil
        )
        record.save!
        create_state_log!(user: user, prev_state: prev_state, next_state: next_state,
                          reason: reason, source: source, changed_by: changed_by, now: now)
        record
      end
    end

    def close_open_logs!(user_id, now)
      Omni::AgentStateLog.for_account(@account.id).where(user_id: user_id).open_entries.find_each do |entry|
        entry.update!(ended_at: now, duration_sec: [(now - entry.started_at).to_i, 0].max)
      end
    end

    def create_state_log!(user:, prev_state:, next_state:, reason:, source:, changed_by:, now:)
      Omni::AgentStateLog.create!(
        account: @account,
        user: user,
        previous_state: prev_state,
        state: next_state,
        not_ready_reason: reason,
        reason_name_snapshot: reason&.name,
        source: source.to_s,
        changed_by_user: changed_by,
        started_at: now
      )
    end

    def apply_workgroup_readiness!(user, readiness_map)
      readiness_map.each do |wg_id, ready_flag|
        member = Omni::WorkgroupMember
                 .joins(:workgroup)
                 .where(user_id: user.id, workgroup_id: wg_id.to_i)
                 .where(Omni::Workgroup.table_name => { account_id: @account.id, allow_agent_readiness: true })
                 .first
        next unless member

        member.update!(agent_ready: ActiveModel::Type::Boolean.new.cast(ready_flag))
      end
    end

    def broadcast_state_change(agent_state, reason, source)
      payload = {
        user_id: agent_state.user_id,
        state: agent_state.state,
        not_ready_reason_id: reason&.id,
        not_ready_reason_name: reason&.name,
        source: source.to_s,
        since: agent_state.since.iso8601
      }
      Omni::MonitorBroadcaster.broadcast(account_id: @account.id, event: 'agent_state.changed', payload: payload)
      Omni::MonitorBroadcaster.broadcast_agent_state_to_user(
        user: agent_state.user, account_id: @account.id, payload: payload
      )
      Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'agent_state.changed')
    end
  end
end
