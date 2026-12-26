# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Store messages: the connected stores, the rule of each event and what happened lately. Admin only.
      # The workspace switch is one of the Livechat settings switches.
      class StoreEventsController < BaseController
        LOG_LIMIT = 50

        # The screen translates these; any other refusal is `invalid`.
        CODES = %i[channel_required channel_not_whatsapp template_unknown template_not_approved template_needs_marketing
                   template_needs_utility values_missing template_unsupported max_age_too_short status_map_invalid].freeze

        before_action -> { require_role!('admin') }
        rescue_from ActiveRecord::RecordInvalid do |e|
          code = e.record.errors.map(&:type).find { |type| CODES.include?(type) }
          render_invalid(code&.to_s || 'invalid')
        end

        def show
          render json: {
            enabled: Omni::StoreEvents.enabled?(current_workspace.id),
            connections: connections.order(:id).map { |row| serialize_connection(row) },
            rules: serialized_rules, channels: whatsapp_channels.map { |config| serialize_channel(config) },
            values: Omni::StoreEventRule::VALUES,
            consent_statement: Omni::StoreEvents::ConsentStatement.current(current_workspace.id),
            queued: Omni::StoreEvent.waiting_recipients(current_workspace.id).count
          }
        end

        def log
          rows = Omni::StoreEvent.where(account_id: current_workspace.id).order(id: :desc).limit(LOG_LIMIT)
          rows = rows.includes(:store_connection, recipient: :campaign)
          render json: { events: rows.map { |event| serialize_event(event) } }
        end

        def create_connection
          connection = connections.new(connection_params.merge(account_id: current_workspace.id))
          given = params[:secret].to_s.strip
          return render_invalid('secret_required') if given.blank? && Omni::StoreConnection::PLATFORM_SECRET.include?(connection.platform)

          connection.secret = given.presence || SecureRandom.hex(32)
          connection.save!
          audit('store_events.connection_created', connection)
          # The secret we made is shown once, here.
          render json: { connection: serialize_connection(connection), secret: (connection.secret if given.blank?) },
                 status: :created
        end

        def update_connection
          connection = connections.find(params[:id])
          connection.secret = params[:secret].to_s.strip if params[:secret].to_s.strip.present?
          connection.update!(connection_params.except(:platform))
          audit('store_events.connection_updated', connection)
          render json: { connection: serialize_connection(connection) }
        end

        # Off at once, so nothing more is received or sent; the rows go in a job.
        def destroy_connection
          connection = connections.find(params[:id])
          connection.update!(enabled: false, removed_at: Time.current)
          Omni::StoreCancelJob.perform_later(current_workspace.id, connection.id)
          audit('store_events.connection_deleted', connection)
          render json: { deleted: true, id: connection.id }
        end

        # A secret we made is made again, shown once; the address stays. A platform's own key is edited instead.
        def renew_secret
          connection = connections.find(params[:id])
          return render_invalid('secret_from_platform') if Omni::StoreConnection::PLATFORM_SECRET.include?(connection.platform)

          secret = SecureRandom.hex(32)
          connection.update!(secret: secret)
          audit('store_events.secret_renewed', connection)
          render json: { secret: secret }
        end

        def cancel_queued
          Omni::StoreCancelJob.perform_later(current_workspace.id)
          Omni::AuditLog.record!(action: 'store_events.queued_cancelled', actor_user_id: current_omni_user.id,
                                 account_id: current_workspace.id, target_type: 'Account', target_id: current_workspace.id,
                                 metadata: {}, request: request)
          render json: { ok: true }
        end

        def update_rule
          return render_invalid('unknown_event') unless Omni::StoreEventRule::EVENTS.include?(params[:event_type])

          rule = Omni::StoreEventRule.find_or_initialize_by(account_id: current_workspace.id, event_type: params[:event_type])
          rule.assign_attributes(rule_params)
          rule.validate!
          if Omni::StoreEvents::ConsentStatement.needed?(rule) &&
             !Omni::StoreEvents::ConsentStatement.record!(current_workspace, current_omni_user, params[:consent_statement], request)
            return render_invalid('consent_statement_required')
          end

          rule.save!
          audit('store_events.rule_updated', rule, event_type: rule.event_type, enabled: rule.enabled,
                                                   template_name: rule.template_name)
          render json: { rule: serialize_rule(rule) }
        end

        # Shows what a real event would meet. Nothing is sent and nobody is written to.
        def test
          return render_invalid('unknown_event') unless Omni::StoreEventRule::EVENTS.include?(params[:event_type])

          event = Omni::StoreEvents::TestEvent.call(connections.find(params[:connection_id]), params[:event_type])
          audit('store_events.test_sent', event.store_connection, event_type: event.event_type)
          render json: { event: serialize_event(event) }, status: :created
        end

        private

        def connections = Omni::StoreConnection.where(account_id: current_workspace.id, removed_at: nil)

        def whatsapp_channels
          Omni::ChannelConfig.where(account_id: current_workspace.id, channel_kind: 'whatsapp_cloud')
                             .includes(inbox: :channel).order(:id)
        end

        def connection_params
          permitted = params.permit(:name, :platform, :enabled, status_map: {}).to_h.symbolize_keys
          permitted[:status_map] = permitted[:status_map].to_h if permitted.key?(:status_map)
          permitted
        end

        def rule_params
          params.permit(:enabled, :channel_config_id, :template_name, :template_language, :button_value, :header_media_url,
                        :wait_minutes, :max_age_minutes, variables: []).to_h
        end

        def serialized_rules
          saved = Omni::StoreEventRule.where(account_id: current_workspace.id).index_by(&:event_type)
          Omni::StoreEventRule::EVENTS.map do |type|
            wait = type == Omni::StoreEventRule::CART_EVENT ? 60 : 0
            serialize_rule(saved[type] || Omni::StoreEventRule.new(event_type: type, wait_minutes: wait))
          end
        end

        def serialize_rule(rule)
          rule.slice(:event_type, :enabled, :channel_config_id, :template_name, :template_language, :variables,
                     :button_value, :header_media_url, :wait_minutes, :max_age_minutes).merge(category: rule.category)
        end

        def serialize_connection(connection)
          connection.slice(:id, :name, :platform, :enabled, :status_map)
                    .merge(path: "/api/omni/v1/webhooks/stores/#{connection.token}",
                           user: (Omni::StoreConnection::BASIC_USER if connection.platform == 'zid'))
        end

        def serialize_channel(config)
          templates = Array(config.inbox.channel.message_templates).select { |t| t['status'].to_s.casecmp?('APPROVED') }
          { id: config.id, name: config.brand_label.presence || config.inbox.name,
            templates: templates.map { |t| serialize_template(t) } }
        end

        def serialize_template(template)
          meta = Omni::WhatsappTemplateSerializer.call(template)
          { name: template['name'], language: template['language'], category: template['category'].to_s.upcase,
            body: meta[:body_text], variables: meta[:body_variables], button: meta[:buttons].any? { |b| b[:url_has_variable] },
            media_header: Omni::CampaignTemplateRequirements::MEDIA.include?(meta.dig(:header, :format)) }
        end

        # No phone, name or message text.
        def serialize_event(event)
          status, reason = outcome(event)
          { id: event.id, event_type: event.event_type, order_number: event.order_number,
            store: event.store_connection&.name, status: status, reason: reason,
            received_at: event.created_at.iso8601, due_at: event.due_at&.iso8601 }
        end

        # A queued event's outcome is its recipient's.
        def outcome(event)
          return [event.status, event.reason] unless event.status == 'queued'

          recipient = event.recipient
          return %w[skipped removed] unless recipient

          case recipient.status
          when 'pending', 'sending' then ['queued', recipient.campaign.pause_reason]
          when 'cancelled' then ['skipped', recipient.campaign.pause_reason]
          when 'failed' then ['failed', recipient.error_code]
          else [recipient.status, nil]
          end
        end

        def render_invalid(code)
          render json: { error: 'unprocessable_entity', message: code }, status: :unprocessable_entity
        end

        def audit(action, target, metadata = nil)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: target.class.name, target_id: target.id,
            metadata: metadata || { name: target.name, platform: target.platform, enabled: target.enabled }, request: request
          )
        end
      end
    end
  end
end
