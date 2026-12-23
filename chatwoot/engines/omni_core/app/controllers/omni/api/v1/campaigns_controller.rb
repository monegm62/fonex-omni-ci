# frozen_string_literal: true

module Omni
  module Api
    module V1
      class CampaignsController < BaseController
        before_action -> { require_role!('admin') }

        rescue_from Omni::CampaignCreateService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        rescue_from Omni::CampaignCreateService::ConflictError, Omni::CampaignLifecycleService::ConflictError do |e|
          render json: { error: 'conflict', message: e.message }, status: :conflict
        end

        DEFAULT_LIMIT = 20
        MAX_LIMIT = 100

        def index
          page, limit = pagination_params
          scope = Omni::Campaign.for_account(current_workspace.id)
                                .includes(channel_config: { inbox: :channel })
                                .order(created_at: :desc, id: :desc)
          total = scope.count
          records = scope.offset((page - 1) * limit).limit(limit).to_a
          counters_map = Omni::CampaignCountersService.for_campaigns(account_id: current_workspace.id, campaigns: records)
          data = records.map { |camp| Omni::CampaignSerializer.campaign(camp, counters: counters_map[camp.id]) }
          render json: { data: data, pagination: build_pagination(total, page, limit) }
        end

        def show
          camp = find_campaign!
          counters = Omni::CampaignCountersService.for_campaign(camp)
          render json: Omni::CampaignSerializer.campaign(camp, counters: counters, include_detail: true)
        end

        def recipients
          camp = find_campaign!
          page, limit = pagination_params
          scope = Omni::CampaignRecipient.for_account(current_workspace.id).where(campaign_id: camp.id)
          status = params[:status].to_s.strip
          scope = scope.where(status: status) if status.present? && Omni::CampaignRecipient::STATUSES.include?(status)
          total = scope.count
          rows = scope.order(:id).offset((page - 1) * limit).limit(limit).to_a
          accessible_ids = accessible_conversation_ids_for(rows)
          data = rows.map { |rec| Omni::CampaignSerializer.recipient(rec, accessible_conversation_ids: accessible_ids) }
          render json: { data: data, pagination: build_pagination(total, page, limit) }
        end

        def create
          permitted = params.permit(
            :idempotency_key, :name, :channel_id, :template_name, :language,
            :audience_upload_id, :scheduled_at, :confirm_restriction_lifted, static_params: {}
          ).to_h
          campaign, created = Omni::CampaignCreateService.new(
            account: current_workspace, user: current_omni_user, params: permitted, request: request
          ).call
          counters = Omni::CampaignCountersService.for_campaign(campaign)
          render json: Omni::CampaignSerializer.campaign(campaign, counters: counters),
                 status: created ? :created : :ok
        end

        def cancel
          camp = Omni::CampaignLifecycleService.new(
            campaign: find_campaign!, user: current_omni_user, request: request
          ).cancel!
          render json: Omni::CampaignSerializer.campaign(camp, counters: Omni::CampaignCountersService.for_campaign(camp))
        end

        def resume
          camp = Omni::CampaignLifecycleService.new(
            campaign: find_campaign!, user: current_omni_user, request: request
          ).resume!(confirm_restriction_lifted: ActiveModel::Type::Boolean.new.cast(params[:confirm_restriction_lifted]))
          render json: Omni::CampaignSerializer.campaign(camp, counters: Omni::CampaignCountersService.for_campaign(camp))
        end

        private

        def find_campaign!
          Omni::Campaign.for_account(current_workspace.id)
                        .includes(channel_config: { inbox: :channel })
                        .find(params[:id])
        end

        def accessible_conversation_ids_for(rows)
          conv_ids = rows.filter_map(&:conversation_id).uniq
          return Set.new if conv_ids.empty?

          Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          ).accessible_relation.where(id: conv_ids).pluck(:id).to_set
        end

        def pagination_params
          page = [params[:page].to_i, 1].max
          raw_limit = params[:limit].to_i
          limit = raw_limit.positive? ? [raw_limit, MAX_LIMIT].min : DEFAULT_LIMIT
          [page, limit]
        end

        def build_pagination(total, page, limit)
          total_pages = total.zero? ? 0 : (total.to_f / limit).ceil
          {
            total: total, limit: limit, page: page, totalPages: total_pages,
            hasNextPage: page < total_pages, hasPrevPage: page > 1 && total_pages.positive?
          }
        end
      end
    end
  end
end
