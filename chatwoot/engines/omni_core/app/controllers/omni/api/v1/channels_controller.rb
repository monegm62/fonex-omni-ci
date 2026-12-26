# frozen_string_literal: true

module Omni
  module Api
    module V1
      class ChannelsController < BaseController
        before_action -> { require_role!('admin') },
                      only: %i[show create update destroy rotate_hmac sync_templates subscribe_webhook health]
        before_action -> { require_role!('agent') }, only: %i[index comments]
        before_action :load_channel_config, only: %i[show update destroy rotate_hmac sync_templates subscribe_webhook comments]

        rescue_from Omni::ChannelProvisioner::ProvisionError do |e|
          render json: { error: e.code || 'unprocessable_entity', code: e.code, message: e.message }.compact,
                 status: :unprocessable_entity
        end

        def index
          scope = filtered_channels_scope
          page = [params[:page].to_i, 1].max
          per_page = params[:per_page].to_i.clamp(1, 50)
          per_page = 20 if params[:per_page].blank?

          total = scope.count
          records = scope.offset((page - 1) * per_page).limit(per_page)
          license = Omni::License.for_account(current_workspace.id)

          render json: {
            channels: records.map { |c| serializer.summary(c) },
            meta: { total: total, page: page, per_page: per_page },
            limits: license.channel_usage_summary(current_workspace.id)
          }
        end

        def show
          render json: { channel: serializer.detail(@channel_config) }
        end

        # Phase 11 B3: Admin-only channel health overview (never calls Meta).
        def health
          render json: {
            channels: Omni::ChannelHealthEvaluator.new.serialize_for_account(current_workspace)
          }
        end

        def create
          config = provisioner.create!(kind: params[:channel_kind], attrs: channel_attrs)
          record_audit('channel.created', config, { channel_kind: config.channel_kind, tag: config.tag })
          render json: { channel: serializer.detail(config) }, status: :created
        end

        def update
          config = provisioner.update!(config: @channel_config, attrs: channel_attrs)
          record_audit('channel.updated', config, { tag: config.tag, enabled: config.enabled })
          render json: { channel: serializer.detail(config) }
        end

        def destroy
          meta = { channel_kind: @channel_config.channel_kind, tag: @channel_config.tag }
          provisioner.destroy!(config: @channel_config)
          record_audit('channel.deleted', @channel_config, meta)
          render json: { ok: true }
        end

        def rotate_hmac
          unless @channel_config.channel_kind == 'webchat'
            render json: { error: 'unprocessable_entity', message: 'HMAC rotation applies to webchat channels only' },
                   status: :unprocessable_entity
            return
          end

          channel = @channel_config.inbox.channel
          channel.regenerate_hmac_token
          record_audit('channel.hmac_rotated', @channel_config, { tag: @channel_config.tag })
          render json: { hmac_token: channel.hmac_token, channel: serializer.detail(@channel_config) }
        end

        def sync_templates
          unless @channel_config.channel_kind == 'whatsapp_cloud'
            render json: { error: 'unprocessable_entity', message: 'Template sync applies to WhatsApp Cloud channels only' },
                   status: :unprocessable_entity
            return
          end

          Omni::WhatsappTemplateSyncJob.perform_later(@channel_config.id)
          record_audit('channel.templates_sync_requested', @channel_config, { tag: @channel_config.tag })
          render json: { queued: true, channel_id: @channel_config.id }, status: :accepted
        end

        def subscribe_webhook
          subscriber = { 'whatsapp_cloud' => Omni::WhatsappWebhookSubscriber }[@channel_config.channel_kind]
          subscriber ||= Omni::MetaPageSubscriber if Omni::ChannelMetaConcern::KINDS.include?(@channel_config.channel_kind)
          unless subscriber
            render json: { error: 'unprocessable_entity', message: 'Webhook subscription applies to Meta channels only' },
                   status: :unprocessable_entity
            return
          end

          error = subscriber.call(@channel_config)
          record_audit('channel.webhook_subscribed', @channel_config, { tag: @channel_config.tag, error: error }.compact)
          render json: { channel: serializer.detail(@channel_config) }
        end

        def comments
          visible = Omni::CommentVisibility.conversations(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          )
          rows = @channel_config.social_comments.where(conversation_id: visible.select(:id)).recent.limit(100)
          render json: {
            comments: rows.map do |c|
              {
                id: c.id,
                platform: c.platform,
                post_id: c.post_id,
                external_comment_id: c.external_comment_id,
                parent_comment_id: c.parent_comment_id,
                commenter_name: c.commenter_name,
                body: c.body,
                permalink_url: c.permalink_url,
                conversation_id: c.conversation_id,
                is_hidden: c.is_hidden,
                is_deleted: c.is_deleted,
                dm_replied_at: c.dm_replied_at&.iso8601,
                created_at: c.created_at.iso8601
              }
            end
          }
        end

        private

        def filtered_channels_scope
          scope = Omni::ChannelConfig.for_account(current_workspace.id)
                                     .joins(:inbox).includes(inbox: :channel).order(created_at: :desc)
          if params[:kind].present? && Omni::ChannelConfig::KINDS.include?(params[:kind].to_s)
            scope = scope.where(channel_kind: params[:kind].to_s)
          end
          if params[:q].present?
            q = "%#{ActiveRecord::Base.sanitize_sql_like(params[:q].to_s.strip.downcase)}%"
            scope = scope.where('LOWER(inboxes.name) LIKE :q OR LOWER(omni.channel_configs.brand_label) LIKE :q ' \
                                'OR LOWER(omni.channel_configs.tag) LIKE :q', q: q)
          end
          scope
        end

        def load_channel_config
          @channel_config = Omni::ChannelConfig.for_account(current_workspace.id)
                                               .includes(inbox: :channel)
                                               .find(params[:id])
        end

        def provisioner
          @provisioner ||= Omni::ChannelProvisioner.new(account: current_workspace)
        end

        def serializer
          @serializer ||= Omni::ChannelSerializer.new(base_url: request.base_url)
        end

        def channel_attrs
          permitted = params.permit(
            :name, :tag, :brand_label, :enabled, :banner_url, :website_url,
            :provider, :phone_number, :phone_number_id, :business_account_id, :api_key, :app_secret,
            :webhook_verify_token, :marketing_route, :messaging_account_id, :page_id, :page_access_token, :user_access_token,
            :instagram_id, :access_token, :auth_type, :email,
            :imap_enabled, :imap_address, :imap_port, :imap_login, :imap_password, :imap_enable_ssl,
            :smtp_enabled, :smtp_address, :smtp_port, :smtp_login, :smtp_password, :smtp_domain,
            widget_settings: {}, inactivity_settings: {}
          )
          permitted.to_h.symbolize_keys
        end

        def record_audit(action, config, metadata)
          Omni::AuditLog.record!(
            action: action,
            actor_user_id: current_omni_user.id,
            account_id: current_workspace.id,
            target_type: 'Omni::ChannelConfig',
            target_id: config.id,
            metadata: metadata,
            request: request
          )
        end
      end
    end
  end
end
