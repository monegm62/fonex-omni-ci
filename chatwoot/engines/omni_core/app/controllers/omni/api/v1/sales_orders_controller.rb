# frozen_string_literal: true

module Omni
  module Api
    module V1
      class SalesOrdersController < BaseController
        skip_before_action :authenticate_oidc_user!
        before_action :authenticate_sales_order_caller!

        def create
          order, created = Omni::SalesOrderUpsertService.new(
            account: @target_account,
            params: order_params.to_h.symbolize_keys,
            actor_user: @actor_user,
            auth_mode: @auth_mode,
            request: request
          ).call

          render json: { order: serialize_order(order) }, status: created ? :created : :ok
        rescue Omni::SalesOrderUpsertService::ValidationError => e
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        private

        def authenticate_sales_order_caller!
          api_key = request.headers['X-Omni-Api-Key'].to_s.strip
          return authenticate_api_key!(api_key) if api_key.present?

          authenticate_admin_jwt!
        end

        def authenticate_api_key!(api_key)
          setting = Omni::WorkspaceSetting.find_by_sales_api_key(api_key)
          if setting&.account
            return render json: { error: 'workspace_suspended' }, status: :forbidden unless Omni::CompanyStatus.active?(setting.account_id)

            @target_account = setting.account
            @actor_user = nil
            @auth_mode = 'workspace_api_key'
            return
          end

          render json: { error: 'unauthorized', message: 'Invalid X-Omni-Api-Key' }, status: :unauthorized
        end

        def authenticate_admin_jwt!
          authenticate_oidc_user!
          return if performed?

          require_role!('admin')
          return if performed?

          if current_workspace.nil?
            render json: { error: 'forbidden', message: 'Workspace context required' }, status: :forbidden
            return
          end

          @target_account = current_workspace
          @actor_user = current_omni_user
          @auth_mode = 'admin_jwt'
        end

        def order_params
          params.permit(
            :external_order_id, :source_platform, :status, :currency, :amount_cents,
            :campaign_ref, :ordered_at, :conversation_id, :inbox_id, :contact_id, :agent_id,
            metadata: {}
          )
        end

        def serialize_order(order)
          {
            id: order.id,
            external_order_id: order.external_order_id,
            source_platform: order.source_platform,
            status: order.status,
            currency: order.currency,
            amount_cents: order.amount_cents,
            campaign_ref: order.campaign_ref,
            ordered_at: order.ordered_at.iso8601,
            conversation_id: order.conversation_id,
            inbox_id: order.inbox_id,
            contact_id: order.contact_id,
            agent_id: order.agent_id
          }
        end
      end
    end
  end
end
