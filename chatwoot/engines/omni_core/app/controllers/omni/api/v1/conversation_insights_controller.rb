# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Staff correct the AI's Sales Insights outcome of a conversation (owner
      # decision, wayfinder #22). Supervisor and above; a supervisor of a
      # workspace that filters by assigned workgroup reaches only the
      # conversations of their workgroups. The row is marked corrected (who,
      # when), the nightly extraction never overwrites it, and an audit row
      # keeps the AI's values and the correction to improve the AI later.
      #
      # PATCH /api/omni/v1/conversation-insights/:conversation_id
      #   { classification, root_cause?, evidence? } -> { insight }
      class ConversationInsightsController < BaseController
        before_action -> { require_role!('supervisor') }

        def update
          insight = find_insight
          from = insight.slice(:classification, :root_cause)
          insight.assign_attributes(correction_attributes)
          insight.assign_attributes(corrected_by_id: current_omni_user.id, corrected_at: Time.current)
          return render_invalid(insight) unless insight.save

          audit!(insight, from)
          render json: { insight: serialize(insight) }
        end

        private

        def find_insight
          conversation = ::Conversation.find_by!(account_id: current_workspace&.id, id: params[:conversation_id])
          raise ActiveRecord::RecordNotFound unless visible?(conversation)

          Omni::ConversationInsight.find_by!(account_id: conversation.account_id, conversation_id: conversation.id)
        end

        def visible?(conversation)
          scope = Omni::Reports::ScopeContext.new(account: current_workspace, user: current_omni_user,
                                                  role: current_workspace_role)
          return true unless scope.restricted?

          teams = Omni::Workgroup.where(id: scope.restricted_workgroup_ids).pluck(:chatwoot_team_id).compact
          teams.include?(conversation.team_id)
        end

        def correction_attributes
          classification = params[:classification].to_s
          attrs = { classification: classification,
                    root_cause: classification == 'abandoned_order' ? params[:root_cause].presence : nil }
          attrs[:evidence] = params[:evidence].to_s.strip.presence if params.key?(:evidence)
          attrs
        end

        def audit!(insight, from)
          Omni::AuditLog.record!(
            action: 'conversation_insight.corrected', actor_user_id: current_omni_user.id,
            account_id: insight.account_id, target_type: 'Omni::ConversationInsight', target_id: insight.id,
            metadata: { conversation_id: insight.conversation_id, from: from,
                        to: insight.slice(:classification, :root_cause) },
            request: request
          )
        end

        def serialize(insight)
          insight.slice(:conversation_id, :classification, :root_cause, :confidence, :evidence, :corrected_by_id)
                 .merge(corrected_at: insight.corrected_at&.iso8601)
        end

        def render_invalid(insight)
          render json: { error: 'unprocessable_entity', message: insight.errors.full_messages.join(', ') },
                 status: :unprocessable_entity
        end
      end
    end
  end
end
