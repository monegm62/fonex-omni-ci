# frozen_string_literal: true

module Omni
  # Supervisor+ Realtime Monitor ActionCable channel with workgroup-scoped stream isolation
  # (:full for unrestricted admins/supervisors, :signals for filter_by_assigned_workgroup
  # supervisors) and periodic 60s JWT/membership/role revalidation (🟡 7).
  #
  # Review of phases 4-6:
  # - Must fix 1: a subscription is confirmed once, so a later rejection never reaches the
  #   client. When the token or the access is no longer valid the channel stops its streams
  #   and transmits `monitor.reauth_required`; the client then subscribes again with its
  #   current token (and shows "not live" + polls until it is confirmed).
  # - Must fix 2: the restricted flag ("filter by assigned workgroup" setting, or a role change
  #   between admin and supervisor) is compared on every revalidation; when it changed the channel
  #   moves to the right stream and transmits `monitor.scope_changed` so the client refetches
  #   its rows with the new scope.
  class MonitorChannel < ::ActionCable::Channel::Base
    include Omni::JwtConnection

    REAUTH_EVENT = 'monitor.reauth_required'
    SCOPE_CHANGED_EVENT = 'monitor.scope_changed'

    periodically :revalidate, every: 60.seconds

    def subscribed
      @account_id = params[:account_id].to_i
      @token = params[:token].to_s
      auth = authorize_monitor_access(@token, @account_id)
      return reject unless auth

      @user_id = auth[:user].id
      @restricted = auth[:restricted]
      subscribe_streams!
      Omni::MonitorSnapshotPublisher.watched!(@account_id, opened: true)
    rescue StandardError
      reject
    end

    private

    def revalidate
      return if @revoked

      auth = begin
        authorize_monitor_access(@token, @account_id)
      rescue StandardError
        nil
      end
      return revoke! unless auth

      Omni::MonitorSnapshotPublisher.watched!(@account_id)
      return if auth[:restricted] == @restricted

      @restricted = auth[:restricted]
      stop_all_streams
      subscribe_streams!
      transmit({ event: SCOPE_CHANGED_EVENT, data: { restricted: @restricted } })
    end

    def subscribe_streams!
      stream_from stream_for_scope(@restricted)
      stream_from(Omni::AccessInvalidation.monitor_user_stream(@account_id, @user_id)) { revalidate }
    end

    def revoke!
      @revoked = true
      stop_all_streams
      reject
      transmit({ event: REAUTH_EVENT, data: {} })
    end

    def stream_for_scope(restricted)
      if restricted
        Omni::MonitorBroadcaster.signals_stream(@account_id)
      else
        Omni::MonitorBroadcaster.full_stream(@account_id)
      end
    end

    def authorize_monitor_access(token, account_id)
      return nil if token.blank? || account_id <= 0

      auth = authenticate_cable_jwt(token)
      membership = Omni::WorkspaceMembership.active.find_by(user_id: auth[:user].id, account_id: account_id)
      return nil unless membership

      role = Omni::Rbac.effective_role(membership.role, auth[:role])
      return nil unless Omni::Rbac.at_least?(role, 'supervisor')

      account = ::Account.active.find_by(id: account_id)
      return nil unless account

      restricted = Omni::WorkgroupVisibilityScope.new(account: account, user: auth[:user], role: role).restricted?
      { user: auth[:user], role: role, restricted: restricted }
    end
  end
end
