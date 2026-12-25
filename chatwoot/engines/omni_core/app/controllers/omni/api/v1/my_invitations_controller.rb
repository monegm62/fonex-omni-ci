# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 S2: the invitations of the signed-in person, whatever workspace they are in, if any.
      # Omni::Invitation.visible_to decides which ones are theirs; any other is a 404.
      class MyInvitationsController < BaseController
        self.actions_without_workspace = %w[index claim accept reject].freeze

        def index
          state = Omni::Invitation::STATES.include?(params[:state]) ? params[:state] : 'pending'
          rel = state == 'pending' ? mine.usable : mine.where(state: state)
          items = rel.includes(:account, :inviter).order(created_at: :desc, id: :desc).limit(100)
          render json: { invitations: items.map { |i| serialize_invitation(i) } }
        end

        def claim
          render json: { invitation: serialize_invitation(answer.claim!(params[:token].to_s)) }
        end

        def accept
          invitation = answer.accept!(mine.find(params[:id]))
          render json: { workspace: { id: invitation.account_id, name: invitation.account.name } }
        end

        def reject
          answer.reject!(mine.find(params[:id]))
          render json: { rejected: true }
        end

        private

        def mine
          Omni::Invitation.visible_to(current_omni_user, current_claims)
        end

        def answer
          Omni::InvitationAnswer.new(user: current_omni_user, claims: current_claims, request: request)
        end

        def serialize_invitation(invitation)
          {
            id: invitation.id, workspace_name: invitation.account.name, role: invitation.role, state: invitation.state,
            inviter_name: invitation.inviter&.available_name, created_at: invitation.created_at.iso8601
          }
        end
      end
    end
  end
end
