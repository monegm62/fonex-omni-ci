# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Everything the installation owner may do, in one place (blueprint 2.3 and 3.1). No other
      # controller gives the owner anything: inside a workspace he needs a membership like anyone.
      class InstallationWorkspacesController < BaseController
        include Omni::MailServerActions
        include Omni::LicenceActions
        include Omni::MessageCleanupActions
        include Omni::BackupActions

        self.actions_without_workspace = %w[index create update invite_admin update_maintenance update_support
                                            mail_server update_mail_server test_mail_server
                                            show_licence update_licence show_backup update_backup_place test_backup_place
                                            confirm_backup_host update_backup_emails test_backup_alert update_backup_password
                                            show_message_cleanup update_message_cleanup].freeze

        LIMITS = %i[max_users max_channels max_ai_cost_cents].freeze

        class Refused < StandardError
          attr_reader :code, :status

          def initialize(code, message, status = :unprocessable_entity)
            super(message)
            @code = code
            @status = status
          end
        end

        rescue_from Refused do |e|
          render json: { error: e.code, message: e.message }, status: e.status
        end

        before_action :require_installation_owner!

        def index
          page = Omni::CompanyDirectory.new(owner: current_omni_user).page(params[:q], page: params[:page], per_page: params[:per_page])
          installation = Omni::Installation.current
          render json: page.merge(maintenance: installation.maintenance, support_url: installation.support_url)
        end

        def create
          attrs = required(:name, :timezone, :admin_name, :admin_email)
          result = Omni::WorkspaceCreator.new(actor: current_omni_user, claims: current_claims, request: request).create!(**attrs)
          render_workspace(result.account, :created, email_sent: result.sent&.email_sent, link: result.sent&.link)
        rescue Omni::WorkspaceCreator::NameTaken
          raise Refused.new('name_taken', 'There is an existing business registered using the same name')
        rescue Omni::WorkspaceCreator::BadTimezone
          raise Refused.new('invalid_timezone', 'Select a time zone')
        end

        def update
          account = ::Account.find(params[:id])
          # The limits go first: omni-ai may be unreachable, and then nothing is changed.
          change_limits!(account) if (LIMITS + %i[ends_on]).any? { |key| params.key?(key) }
          rename!(account) if params.key?(:name)
          change_status!(account, params[:status].to_s) if params.key?(:status)
          render_workspace(account, :ok)
        end

        def invite_admin
          account = ::Account.find(params[:id])
          attrs = required(:name, :email)
          email = valid_email!(attrs[:email])
          raise Omni::InvitationError, :cannot_invite_self if [current_omni_user.email.downcase, current_claims[:email]].include?(email)

          sent = Omni::InvitationActions.new(account: account, actor: current_omni_user, request: request, as_owner: true)
                                        .invite_admin!(email: email, name: attrs[:name])
          response.set_header('Cache-Control', 'no-store')
          render json: { email_sent: sent.email_sent, link: sent.link }.compact, status: :created
        end

        def update_maintenance
          installation = Omni::Installation.current
          installation.update!(maintenance_attributes)
          Omni::AuditLog.record!(action: 'installation.maintenance_updated', actor_user_id: current_omni_user.id,
                                 target_type: 'Omni::Installation', target_id: installation.id,
                                 metadata: installation.maintenance.to_h.slice(:starts_at, :ends_at), request: request)
          render json: { maintenance: installation.maintenance }
        end

        # An empty address hides the button.
        def update_support
          installation = Omni::Installation.current
          url = params[:support_url].to_s.strip.presence
          raise Refused.new('invalid_url', 'Please add a valid url') if url && !web_address?(url)

          installation.update!(support_url: url)
          Omni::AuditLog.record!(action: 'installation.support_updated', actor_user_id: current_omni_user.id,
                                 target_type: 'Omni::Installation', target_id: installation.id, metadata: { url: url }, request: request)
          render json: { support_url: url }
        end

        private

        def web_address?(url)
          uri = URI.parse(url)
          uri.is_a?(URI::HTTP) && uri.host.present? && uri.userinfo.nil? && url.length <= 500
        rescue URI::InvalidURIError
          false
        end

        def require_installation_owner!
          return if Omni::Installation.owner?(current_omni_user)

          render json: { error: 'forbidden', message: 'Only the installation owner may do this' }, status: :forbidden
        end

        # The installation's own server.
        def mail_server_account = nil

        # The workspace header means nothing here.
        def resolve_active_workspace!; end

        def required(*keys)
          values = keys.index_with { |key| params[key].to_s.squish }
          raise Omni::InvitationError, :fill_all_fields if values.values.any?(&:blank?)

          values[:admin_email] = valid_email!(values[:admin_email]) if values[:admin_email]
          values
        end

        def valid_email!(value)
          email = value.to_s.downcase
          raise Omni::InvitationError, :invalid_email unless /\A[^\s@]+@[^\s@]+\.[^\s@]+\z/.match?(email)

          email
        end

        def rename!(account)
          name = params[:name].to_s.squish
          raise Omni::InvitationError, :fill_all_fields if name.blank?

          old = account.name
          return if name == old

          Omni::WorkspaceCreator.with_free_name(name, except: account) { account.update!(name: name) }
          audit_workspace!('workspace.renamed', account, old_name: old, name: name)
        rescue Omni::WorkspaceCreator::NameTaken
          raise Refused.new('name_taken', 'There is an existing business registered using the same name')
        end

        def change_status!(account, status)
          Omni::CompanyStatus.new(account: account, actor: current_omni_user, request: request).change!(status)
        rescue Omni::CompanyStatus::Refused, KeyError
          raise Refused.new('invalid_status', 'Suspend the workspace before closing it')
        end

        def change_limits!(account)
          license = Omni::License.for_account(account.id)
          LIMITS.each { |key| license[key] = whole_number(key) if params.key?(key) }
          license.expires_at = end_of_day(account, params[:ends_on]) if params.key?(:ends_on)
          push_ai_limit!(account, license.max_ai_cost_cents) if license.max_ai_cost_cents_changed?
          return unless license.changed?

          license.save!
          audit_workspace!('workspace.limits_updated', account,
                           license.slice(*LIMITS).merge(expires_at: license.expires_at&.iso8601).symbolize_keys)
        end

        # nil or an empty value: no limit.
        def whole_number(key)
          value = params[key]
          return if value.to_s.strip.empty?

          number = Integer(value.to_s, 10, exception: false)
          raise Refused.new('invalid_limit', 'Enter a positive whole number') unless number&.between?(1, 100_000_000)

          number
        end

        def end_of_day(account, value)
          return if value.to_s.strip.empty?

          zone = Omni::WorkspaceSetting.find_by(account_id: account.id)&.timezone.presence || Omni::WorkingHours.default_timezone
          Date.iso8601(value.to_s).in_time_zone(zone).end_of_day
        rescue Date::Error
          raise Refused.new('invalid_date', 'Enter a valid date')
        end

        def push_ai_limit!(account, cents)
          Omni::AiServiceClient.new.set_cost_limit(account_id: account.id, monthly_cost_cap_cents: cents.to_i)
        rescue Omni::AiServiceClient::Error, SystemCallError, SocketError, Timeout::Error
          raise Refused.new('ai_unavailable', 'The AI service is not available. Try again later.', :service_unavailable)
        end

        def maintenance_attributes
          blank = { maintenance_starts_at: nil, maintenance_ends_at: nil, maintenance_message: nil }
          return blank if params.values_at(:starts_at, :ends_at, :message).all?(&:blank?)

          from = Time.iso8601(params[:starts_at].to_s)
          to = Time.iso8601(params[:ends_at].to_s)
          raise ArgumentError unless to > from

          { maintenance_starts_at: from, maintenance_ends_at: to, maintenance_message: params[:message].to_s.strip.first(500) }
        rescue ArgumentError
          raise Refused.new('invalid_date', 'Enter a start and a later end')
        end

        def audit_workspace!(action, account, metadata)
          Omni::AuditLog.record!(action: action, actor_user_id: current_omni_user.id, account_id: account.id, target_type: 'Account',
                                 target_id: account.id, metadata: metadata, request: request)
        end

        def render_workspace(account, status, **extra)
          item = Omni::CompanyDirectory.new(owner: current_omni_user).find(account.id)
          render json: { workspace: item }.merge(extra.compact), status: status
        end
      end
    end
  end
end
