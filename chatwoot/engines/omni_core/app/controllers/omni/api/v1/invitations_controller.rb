# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 S2: an Admin invites people to the current workspace. Every lookup is inside
      # it, so another workspace's invitation is a 404.
      class InvitationsController < BaseController
        before_action -> { require_role!('admin') }

        PER_PAGE = 25

        def index
          page = [params[:page].to_i, 1].max
          rel = filtered_invitations
          items = rel.order(created_at: :desc, id: :desc).offset((page - 1) * PER_PAGE).limit(PER_PAGE)
          render json: {
            invitations: items.map { |i| serialize_invitation(i) },
            meta: { total: rel.count, page: page, per_page: PER_PAGE }
          }
        end

        def create
          attrs = { name: text_param(:name), email: text_param(:email).downcase, role: text_param(:role) }
          raise Omni::InvitationError, :fill_all_fields if attrs.values.any?(&:blank?)
          # Same rule as the frontend invite dialog: a dot is required after @.
          raise Omni::InvitationError, :invalid_email unless /\A[^\s@]+@[^\s@]+\.[^\s@]+\z/.match?(attrs[:email])

          check_role!(attrs[:role])
          own_emails = [current_omni_user.email.downcase, current_claims[:email]]
          raise Omni::InvitationError, :cannot_invite_self if own_emails.include?(attrs[:email])

          render_sent(actions.create!(**attrs), :created)
        end

        def update
          attrs = {}
          attrs[:full_name] = text_param(:name) if params.key?(:name)
          attrs[:role] = text_param(:role) if params.key?(:role)
          raise Omni::InvitationError, :fill_all_fields if attrs.empty? || attrs[:full_name] == ''

          check_role!(attrs[:role]) if attrs.key?(:role)
          render json: { invitation: serialize_invitation(actions.update!(invitation, attrs)) }
        end

        def resend
          render_sent(actions.resend!(invitation), :ok)
        end

        def destroy
          actions.delete!(invitation)
          head :no_content
        end

        private

        def workspace_invitations
          Omni::Invitation.where(account_id: current_workspace.id)
        end

        def invitation
          @invitation ||= workspace_invitations.find(params[:id])
        end

        def filtered_invitations
          rel = workspace_invitations
          rel = rel.where(role: params[:role].to_s) if Omni::WorkspaceMembership::ROLES.include?(params[:role].to_s)
          return rel if params[:q].blank?

          pattern = "%#{Omni::Invitation.sanitize_sql_like(params[:q].to_s.strip.downcase)}%"
          rel.where('LOWER(full_name) LIKE :q OR email LIKE :q', q: pattern)
        end

        # The link appears here once, and only when the server has no SMTP to send it with.
        def render_sent(sent, status)
          response.set_header('Cache-Control', 'no-store')
          body = { invitation: serialize_invitation(sent.invitation), email_sent: sent.email_sent, link: sent.link }.compact
          render json: body, status: status
        end

        def serialize_invitation(invitation)
          {
            id: invitation.id, name: invitation.full_name, email: invitation.email, role: invitation.role, status: invitation.status,
            initials: user_initials(invitation.full_name), expires_at: invitation.expires_at.iso8601,
            created_at: invitation.created_at.iso8601
          }
        end

        def text_param(key)
          params[key].to_s.squish
        end

        def check_role!(role)
          raise Omni::InvitationError, :invalid_role unless Omni::WorkspaceMembership::ROLES.include?(role)
        end

        def actions
          Omni::InvitationActions.new(account: current_workspace, actor: current_omni_user, request: request)
        end
      end
    end
  end
end
