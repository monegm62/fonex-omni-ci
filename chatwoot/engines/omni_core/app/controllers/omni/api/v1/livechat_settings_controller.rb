# frozen_string_literal: true

module Omni
  module Api
    module V1
      class LivechatSettingsController < BaseController
        INT_SETTINGS = %i[
          agent_disconnect_timeout_sec
          livechat_history_duration_min
          default_handover_timeout_sec
        ].freeze

        BOOL_SETTINGS = %i[
          show_metadata
          show_aggregated_sessions
          show_all_filters
          filter_by_assigned_workgroup
        ].freeze

        before_action -> { require_role!('supervisor') }, except: %i[show]
        before_action -> { require_role!('agent') }, only: %i[show]
        # The AI switches (wayfinder #18) are an Admin decision; a request that
        # carries any of them is refused whole for anyone below Admin.
        before_action -> { require_role!('admin') }, only: %i[update], if: :ai_switches_in_params?
        # The workgroup limit binds supervisors, so only an Admin may change it.
        before_action -> { require_role!('admin') }, only: %i[update], if: -> { params.key?(:filter_by_assigned_workgroup) }
        before_action -> { require_role!('admin') }, only: %i[update], if: lambda {
          Omni::WorkspaceSetting::ADMIN_SWITCHES.each_key.any? { |key| params.key?(key) }
        }

        def show
          render json: settings_payload
        end

        def update
          setting = find_or_build_setting
          switches_before = audit_ai_state(setting)
          admin_switches_before = setting.resolved_admin_switches
          apply_setting_updates!(setting)
          setting.save!
          log_audit('workspace.livechat_settings_updated', setting.id, setting.resolved_livechat_settings)
          log_ai_switches_change(setting, switches_before)
          log_admin_switches_change(setting, admin_switches_before)
          render json: settings_payload
        end

        def create_reason
          next_pos = Omni::NotReadyReason.for_account(current_workspace.id).maximum(:position).to_i + 1
          reason = Omni::NotReadyReason.create!(
            account: current_workspace,
            name: params[:name].to_s.strip,
            position: next_pos
          )
          log_audit('livechat.not_ready_reason_created', reason.id, { name: reason.name })
          render json: { reason: serialize_reason(reason) }, status: :created
        end

        def destroy_reason
          reason = Omni::NotReadyReason.for_account(current_workspace.id).find(params[:id])
          reason_id = reason.id
          reason_name = reason.name
          reason.destroy!
          log_audit('livechat.not_ready_reason_deleted', reason_id, { name: reason_name })
          render json: { deleted: true, id: reason_id }
        end

        def create_label
          next_pos = Omni::ConversationLabel.for_account(current_workspace.id).maximum(:position).to_i + 1
          label = Omni::ConversationLabel.create!(
            account: current_workspace,
            title: params[:title].to_s.strip,
            color: params[:color].presence || '#1B2559',
            position: next_pos
          )
          sync_chatwoot_label(label)
          log_audit('livechat.label_created', label.id, { title: label.title, slug: label.slug })
          render json: { label: serialize_label(label) }, status: :created
        end

        def destroy_label
          label = Omni::ConversationLabel.for_account(current_workspace.id).find(params[:id])
          label_id = label.id
          slug = label.slug
          title = label.title
          label.destroy!
          ::Label.where(account_id: current_workspace.id, title: slug).destroy_all
          log_audit('livechat.label_deleted', label_id, { title: title, slug: slug })
          render json: { deleted: true, id: label_id }
        end

        private

        def find_or_build_setting
          Omni::WorkspaceSetting.find_or_initialize_by(account_id: current_workspace.id)
        end

        def apply_setting_updates!(setting)
          INT_SETTINGS.each { |key| setting.public_send(:"#{key}=", params[key].to_i) if params.key?(key) }
          bool = ActiveModel::Type::Boolean.new
          (BOOL_SETTINGS + Omni::WorkspaceSetting::AI_SWITCHES + Omni::WorkspaceSetting::ADMIN_SWITCHES.keys).each do |key|
            setting.public_send(:"#{key}=", bool.cast(params[key]) == true) if params.key?(key)
          end
          return unless params.key?(:web_search_allowed_domains)

          raw = params[:web_search_allowed_domains]
          setting.web_search_allowed_domains = raw.is_a?(Array) ? raw.filter_map { |d| d.to_s.strip.downcase.presence }.uniq : raw
        end

        def ai_switches_in_params?
          Omni::WorkspaceSetting::AI_SWITCHES.any? { |key| params.key?(key) } || params.key?(:web_search_allowed_domains)
        end

        def audit_ai_state(setting)
          setting.resolved_ai_switches.merge(web_search_allowed_domains: setting.resolved_web_search_allowed_domains)
        end

        def log_ai_switches_change(setting, before)
          after = audit_ai_state(setting)
          return if after == before

          log_audit('workspace.ai_switches_updated', setting.id, { from: before, to: after })
        end

        def log_admin_switches_change(setting, before)
          setting.resolved_admin_switches.each do |key, value|
            next if value == before[key]

            log_audit(Omni::WorkspaceSetting::ADMIN_SWITCHES[key], setting.id, { from: before[key], to: value })
          end
        end

        def sync_chatwoot_label(label)
          cw_label = ::Label.find_or_initialize_by(account_id: current_workspace.id, title: label.slug)
          cw_label.color = label.color
          cw_label.show_on_sidebar = true
          cw_label.save if cw_label.valid?
        end

        def settings_payload
          setting = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id) ||
                    Omni::WorkspaceSetting.new(account_id: current_workspace.id)
          {
            livechat_settings: setting.resolved_livechat_settings,
            not_ready_reasons: Omni::NotReadyReason.for_account(current_workspace.id).ordered.map { |r| serialize_reason(r) },
            labels: Omni::ConversationLabel.for_account(current_workspace.id).ordered.map { |l| serialize_label(l) }
          }
        end

        def serialize_reason(reason)
          { id: reason.id, name: reason.name, position: reason.position }
        end

        def serialize_label(label)
          { id: label.id, title: label.title, slug: label.slug, color: label.color, position: label.position }
        end

        def log_audit(action, resource_id, metadata)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::LivechatSetting', target_id: resource_id, metadata: metadata, request: request
          )
        end
      end
    end
  end
end
