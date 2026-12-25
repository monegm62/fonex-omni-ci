# frozen_string_literal: true

module Omni
  module Api
    module V1
      class ReportsController < BaseController
        before_action :require_workspace!
        before_action -> { require_role!('supervisor') }, except: %i[home_summary rotate_sales_api_key]
        before_action -> { require_role!('agent') }, only: %i[home_summary]
        before_action -> { require_role!('admin') }, only: %i[rotate_sales_api_key]

        DASHBOARDS = [
          { slug: 'live-performance', route: '/supervisor/reports/live-performance', category: 'primary' },
          { slug: 'historical-performance', route: '/supervisor/reports/historical-performance', category: 'primary' },
          { slug: 'csat', route: '/supervisor/reports/csat', category: 'primary' },
          { slug: 'agents-adherence', route: '/supervisor/reports/agents-adherence', category: 'primary' },
          { slug: 'text-search', route: '/supervisor/reports/text-search', category: 'primary' },
          { slug: 'sales-insights', route: '/supervisor/reports/sales-insights', category: 'primary' },
          { slug: 'conversations-labels', route: '/supervisor/reports/conversations-labels', category: 'primary' },
          { slug: 'ads', route: '/supervisor/reports/ads', category: 'primary' },
          { slug: 'agents-activity', route: '/supervisor/reports/agents/activity', category: 'agents' },
          { slug: 'agents-performance', route: '/supervisor/reports/agents/performance', category: 'agents' }
        ].freeze

        def catalog
          render json: { dashboards: DASHBOARDS, options: report_scope.catalog_options }
        end

        def home_summary
          render json: Omni::Reports::HomeSummaryService.new(scope: report_scope).call
        end

        def live_performance
          render json: Omni::Reports::LivePerformanceService.new(scope: report_scope).call(filter_params)
        end

        def historical_performance
          render json: Omni::Reports::HistoricalPerformanceService.new(scope: report_scope).call(filter_params)
        end

        def csat
          render json: Omni::Reports::CsatService.new(scope: report_scope).call(filter_params)
        end

        def agents_adherence
          render json: Omni::Reports::AdherenceService.new(scope: report_scope).call(filter_params)
        end

        def text_search
          render json: Omni::Reports::TextSearchService.new(scope: report_scope, request: request).call(filter_params)
        end

        def sales_insights
          render json: Omni::Reports::SalesInsightsService.new(scope: report_scope).call(filter_params)
        end

        def conversations_labels
          render json: Omni::Reports::LabelsReportService.new(scope: report_scope).call(filter_params)
        end

        def ads
          render json: Omni::Reports::AdsService.new(scope: report_scope).call(filter_params)
        end

        def agents_activity
          render json: Omni::Reports::AgentsActivityService.new(scope: report_scope).call(filter_params)
        end

        def agents_performance
          render json: Omni::Reports::AgentsPerformanceService.new(scope: report_scope).call(filter_params)
        end

        def sla
          render json: Omni::Reports::SlaService.new(scope: report_scope).call(filter_params)
        end

        def export
          result = Omni::Reports::ExportService.new(scope: report_scope, request: request).call(
            slug: params[:slug],
            format: params[:format],
            params: filter_params
          )

          response.set_header('X-Omni-Export-Total', result.total_count.to_s)
          response.set_header('X-Omni-Export-Exported', result.exported_count.to_s)
          response.set_header('X-Omni-Export-Truncated', result.truncated ? 'true' : 'false')
          send_data result.body, filename: result.filename, type: result.content_type, disposition: 'attachment'
        rescue ArgumentError => e
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def rotate_sales_api_key
          setting = Omni::WorkspaceSetting.find_or_create_by!(account_id: current_workspace.id)
          raw_key = setting.generate_sales_api_key!
          Omni::AuditLog.record!(
            action: 'workspace.sales_api_key_rotated',
            actor_user_id: current_omni_user.id,
            account_id: current_workspace.id,
            target_type: 'Omni::WorkspaceSetting',
            target_id: setting.id,
            metadata: { prefix: setting.sales_api_key_prefix },
            request: request
          )
          render json: { api_key: raw_key, prefix: setting.sales_api_key_prefix }
        end

        private

        def require_workspace!
          return if current_workspace.present?

          render json: { error: 'forbidden', message: 'Workspace context required' }, status: :forbidden
        end

        def report_scope
          @report_scope ||= Omni::Reports::ScopeContext.new(
            account: current_workspace,
            user: current_omni_user,
            role: current_workspace_role
          )
        end

        def filter_params
          params.permit(
            :tab, :date, :day_hour, :from, :to, :granularity,
            :workgroup_id, :platform, :channel_id, :agent_id, :session_id,
            :rating, :q, :message_type, :include_private, :status, :label,
            :dissatisfaction_reason, :type, :root_cause, :lead_score,
            :page, :per_page, :handled_page, :card,
            dissatisfaction_reason: [], root_cause: []
          ).to_h.symbolize_keys
        end
      end
    end
  end
end
