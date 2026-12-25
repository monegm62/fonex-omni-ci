# frozen_string_literal: true

module Omni
  module Api
    module V1
      class MetaWebhooksController < ActionController::API
        DEFAULT_MAX_BODY_BYTES = 1_048_576

        def verify
          mode = params['hub.mode'].to_s
          token = params['hub.verify_token'].to_s
          challenge = params['hub.challenge'].to_s

          if mode == 'subscribe' && matching_verify_token?(token)
            render plain: challenge, status: :ok
          else
            render json: { error: 'forbidden', message: 'Invalid webhook verify token' }, status: :forbidden
          end
        end

        def receive
          return render_payload_too_large if request.content_length.to_i > max_body_bytes

          raw_body = request.raw_post
          return render_payload_too_large if raw_body.bytesize > max_body_bytes

          payload = raw_body.present? ? JSON.parse(raw_body) : {}
          events = Omni::MetaCommentsWebhookService.extract_events(payload) +
                   Omni::WhatsappAccountEventHandler.extract_page_policy_events(payload)
          return render json: { ok: true, ingested: 0 } if events.empty?

          signature = request.headers['X-Hub-Signature-256'].to_s
          ingested = process_events(events, raw_body, signature)
          return if performed?

          render json: { ok: true, ingested: ingested }
        rescue JSON::ParserError
          render json: { error: 'bad_request', message: 'Invalid JSON payload' }, status: :bad_request
        end

        private

        def max_body_bytes
          ENV.fetch('OMNI_WEBHOOK_MAX_BODY_BYTES', DEFAULT_MAX_BODY_BYTES).to_i
        end

        def render_payload_too_large
          render json: { error: 'payload_too_large', message: 'Webhook payload exceeds maximum allowed size' },
                 status: :payload_too_large
        end

        def matching_verify_token?(token)
          return false if token.blank?

          Omni::ChannelConfig.where(channel_kind: %w[facebook_comments instagram_comments]).find_each do |cfg|
            expected = cfg.webhook_verify_token.to_s
            next unless expected.bytesize == token.bytesize
            return true if ActiveSupport::SecurityUtils.secure_compare(expected, token)
          end
          false
        end

        def process_events(events, raw_body, signature)
          ingested = 0
          events.each do |event|
            channels = event_channels(event)
            next if channels.empty?

            # A page id is not unique across workspaces: the channel whose own secret signed
            # this call is the one meant, so another workspace cannot take a page's comments
            # away by registering its id (security review, finding 14).
            cfg = channels.find { |channel| signed_by?(channel, raw_body, signature) }
            unless cfg
              render json: { error: 'unauthorized', message: 'Invalid X-Hub-Signature-256' }, status: :unauthorized
              return 0
            end

            if event[:event_kind] == 'page_policy_enforcement'
              Omni::WhatsappAccountEventHandler.handle_page_policy_enforcement!(channel_config: cfg, event: event)
            else
              Omni::MetaCommentIngestJob.perform_later(cfg.id, event.stringify_keys)
            end
            ingested += 1
          end
          ingested
        end

        def signed_by?(channel, raw_body, signature)
          Omni::MetaCommentsWebhookService.valid_signature?(
            raw_body: raw_body, signature_header: signature, app_secret: channel.credentials['app_secret']
          )
        end

        def event_channels(event)
          kinds = event[:event_kind] == 'page_policy_enforcement' ? %w[messenger facebook_comments] : event[:channel_kind]
          Omni::ChannelConfig.where(channel_kind: kinds, external_account_id: event[:external_account_id], enabled: true)
                             .order(:id).to_a
        end
      end
    end
  end
end
