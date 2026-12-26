# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Which of these conversations may this member open? omni-ai asks before it
      # shows a supervisor anything about conversations (AI evaluations). `limited`
      # is false when "Filter by assigned workgroup" does not restrict the member,
      # and then nothing is filtered; otherwise the Unified Inbox's own rule
      # answers. Read-only.
      #
      # POST /api/omni/internal/v1/conversation_visibility { user_id, conversation_ids }
      #   -> { limited, visible_ids }
      class ConversationVisibilityController < BaseController
        MAX_IDS = 1000

        def create
          body = request.request_parameters
          user_id = body['user_id']
          ids = body['conversation_ids']
          return invalid unless user_id.is_a?(Integer) && ids.is_a?(Array) && ids.size <= MAX_IDS && ids.all?(Integer)

          membership = Omni::WorkspaceMembership.active.find_by!(account_id: service_account_id, user_id: user_id)
          render json: visibility(membership, ids)
        end

        private

        def visibility(membership, ids)
          role = Omni::Rbac.effective_role(membership.role, Omni::OidcIdentity.find_by(user_id: membership.user_id)&.omni_role)
          scope = { account: membership.account, user: membership.user, role: role }
          return { limited: false, visible_ids: [] } unless Omni::WorkgroupVisibilityScope.new(**scope).restricted?

          { limited: true, visible_ids: Omni::InboxQueryService.new(**scope).accessible_relation.where(id: ids).pluck(:id) }
        end

        def invalid
          render json: { error: 'unprocessable_entity' }, status: :unprocessable_entity
        end
      end
    end
  end
end
