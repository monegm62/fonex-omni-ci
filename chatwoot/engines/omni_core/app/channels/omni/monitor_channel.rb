# frozen_string_literal: true

module Omni
  # Supervisor+ Realtime Monitor ActionCable channel with workgroup-scoped stream isolation
  # (:full for unrestricted admins/supervisors, :signals for filter_by_assigned_workgroup
  # supervisors) and periodic 60s JWT/membership/role revalidation (🟡 7).
  class MonitorChannel < ::ActionCable::Channel::Base
    include Omni::JwtConnection

    periodically :revalidate, every: 60.seconds

    def subscribed
      @account_id = params[:account_id].to_i
      @token = params[:token].to_s
      auth = authorize_monitor_access(@token, @account_id)
      return reject unless auth

      stream_name = if auth[:restricted]
                      Omni::MonitorBroadcaster.signals_stream(@account_id)
                    else
                      Omni::MonitorBroadcaster.full_stream(@account_id)
                    end
      stream_from stream_name
    rescue StandardError
      reject
    end

    private

    def revalidate
      auth = authorize_monitor_access(@token, @account_id)
      return if auth

      stop_all_streams
      reject
    rescue StandardError
      stop_all_streams
      reject
    end

    def authorize_monitor_access(token, account_id)
      return nil if token.blank? || account_id <= 0

      auth = authenticate_cable_jwt(token)
      membership = Omni::WorkspaceMembership.active.find_by(user_id: auth[:user].id, account_id: account_id)
      return nil unless membership

      role = Omni::Rbac.effective_role(membership.role, auth[:role])
      return nil unless Omni::Rbac.at_least?(role, 'supervisor')

      account = ::Account.find_by(id: account_id)
      return nil unless account

      restricted = Omni::WorkgroupVisibilityScope.new(account: account, user: auth[:user], role: role).restricted?
      { user: auth[:user], role: role, restricted: restricted }
    end
  end
end
