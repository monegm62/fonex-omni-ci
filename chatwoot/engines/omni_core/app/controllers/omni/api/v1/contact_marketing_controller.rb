# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Whether one contact gets marketing messages.
      class ContactMarketingController < BaseController
        before_action -> { require_permission!(:contacts_manage) }, only: %i[update]

        def show
          render json: marketing.state
        end

        # An agent may stop marketing for a customer who asked; only an Admin may start it again.
        def update
          opted_out = params[:opted_out]
          return refuse_change unless [true, false].include?(opted_out) && marketing.state[:available]

          require_role!('admin') unless opted_out
          return if performed?

          opted_out ? marketing.stop! : marketing.allow!
          Omni::AuditLog.record!(
            action: 'campaign.opt_out_updated', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Contact', target_id: params[:id], metadata: { subscribed: !opted_out, source: 'manual' }, request: request
          )
          render json: marketing.state
        end

        private

        def marketing
          @marketing ||= Omni::ContactMarketing.new(account: current_workspace, contact: find_contact!)
        end

        def find_contact!
          Omni::ContactScope.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
                            .apply(current_workspace.contacts).find(params[:id])
        end

        def refuse_change
          render json: { error: 'unprocessable_entity', message: 'opted_out must be true or false, for a contact with a phone number' },
                 status: :unprocessable_entity
        end
      end
    end
  end
end
