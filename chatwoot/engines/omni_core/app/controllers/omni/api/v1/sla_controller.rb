# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The SLA switch and the policies (Admin only).
      class SlaController < BaseController
        before_action -> { require_role!('admin') }

        def show
          render json: payload
        end

        def update_settings
          setting = Omni::WorkspaceSetting.find_or_create_by!(account_id: current_workspace.id)
          enabled = ActiveModel::Type::Boolean.new.cast(params[:enabled]) == true
          if enabled != setting.sla_enabled
            setting.update!(sla_enabled: enabled)
            Omni::Sla.stop_all!(current_workspace.id) unless enabled
            audit!('workspace.sla_updated', 'Omni::WorkspaceSetting', setting.id, { from: !enabled, to: enabled })
          end
          render json: payload
        end

        def create
          return refuse('limit_reached') if policies.count >= Omni::SlaPolicy::MAX_PER_WORKSPACE

          policy = Omni::SlaPolicy.new(account: current_workspace, position: policies.maximum(:position).to_i + 1)
          save!(policy, 'sla.policy_created', :created)
        end

        def update
          save!(policies.find(params[:id]), 'sla.policy_updated', :ok)
        end

        def destroy
          policy = policies.find(params[:id])
          policy.destroy!
          audit!('sla.policy_deleted', 'Omni::SlaPolicy', policy.id, { name: policy.name })
          head :no_content
        end

        # The first matching policy wins, so the order is part of the rules.
        def reorder
          ids = Array(params[:ids]).map(&:to_i)
          return refuse('order_is_incomplete') unless ids.sort == policies.pluck(:id).sort

          Omni::SlaPolicy.transaction do
            ids.each_with_index { |id, index| policies.where(id: id).update_all(position: index + 1, updated_at: Time.current) }
          end
          audit!('sla.policies_reordered', 'Omni::SlaPolicy', nil, { ids: ids })
          render json: payload
        end

        private

        def policies
          Omni::SlaPolicy.for_account(current_workspace.id)
        end

        def save!(policy, action, status)
          policy.assign_attributes(policy_params)
          policy.save!
          audit!(action, 'Omni::SlaPolicy', policy.id, { name: policy.name, terms: policy.terms })
          render json: { policy: serialize(policy) }, status: status
        end

        def policy_params
          params.permit(:name, :business_hours, :first_response_min, :next_response_min, :resolution_min, :warn_before_min,
                        :notify_warning, :notify_breach, inbox_ids: [], workgroup_ids: [], priorities: [], contact_tags: [])
        end

        def payload
          {
            enabled: Omni::Sla.enabled?(current_workspace.id),
            policies: policies.map { |p| serialize(p) },
            options: {
              channels: Omni::ChannelConfig.where(account_id: current_workspace.id).includes(:inbox)
                                           .reject(&:comment_channel?)
                                           .map { |c| { id: c.inbox_id, name: c.brand_label.presence || c.inbox.name } },
              workgroups: Omni::Workgroup.for_account(current_workspace.id).order(:name).map { |w| { id: w.id, name: w.name } },
              contact_tags: current_workspace.labels.reorder(:title).pluck(:title)
            }
          }
        end

        def serialize(policy)
          policy.terms.merge(policy.attributes.slice('id', 'inbox_ids', 'workgroup_ids', 'priorities', 'contact_tags'))
        end

        def refuse(code)
          render json: { error: code, message: code.humanize }, status: :unprocessable_entity
        end

        def audit!(action, type, id, metadata)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: type, target_id: id, metadata: metadata, request: request
          )
        end
      end
    end
  end
end
