# frozen_string_literal: true

module Omni
  module Api
    module V1
      # WhatsApp product catalogue: the Admin's settings per channel, and the agent's picker and send.
      class CataloguesController < BaseController
        before_action -> { require_role!('admin') }, only: %i[show connect update destroy]
        before_action -> { require_role!('agent') }, only: %i[products send_products]

        rescue_from Omni::Catalogue::Error do |e|
          render json: { error: 'unprocessable_entity', code: e.code, message: e.message }, status: :unprocessable_entity
        end

        rescue_from Omni::InboxMessageService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::InboxMessageService::WindowExpiredError do |e|
          render json: { error: 'window_expired', message: e.message }, status: :unprocessable_entity
        end

        def show
          render_catalogue(channel_config)
        end

        def connect
          config = Omni::Catalogue.connect!(channel_config, params[:catalog_id])
          audit('channel.catalogue_connected', config, catalog_id: Omni::Catalogue.settings(config)['catalog_id'])
          render_catalogue(config)
        end

        def update
          attrs = params.permit(:enabled, :cart_enabled, :header_text).to_h.symbolize_keys
          config = Omni::Catalogue.change!(channel_config, attrs)
          audit('channel.catalogue_updated', config, attrs.slice(:enabled, :cart_enabled))
          render_catalogue(config)
        end

        def destroy
          config = Omni::Catalogue.disconnect!(channel_config)
          audit('channel.catalogue_disconnected', config, {})
          render_catalogue(config)
        end

        def products
          config = conversation_config(find_conversation!)
          raise Omni::Catalogue::Error.new('disabled', 'The product catalogue is switched off for this channel') unless
            Omni::Catalogue.enabled?(config)

          search = Omni::Catalogue::ProductSearch.new(config)
          ids = params[:ids].to_s.split(',').compact_blank
          if ids.any?
            found = search.by_retailer_ids(ids).map { |product| Omni::Catalogue::ProductSearch.serialize(product) }
            return render json: { source: 'catalog', products: found }
          end

          render json: search.search(params[:q], agent_desktop_only: current_workspace_role == 'agent')
        end

        def send_products
          conversation = find_conversation!
          content, attributes = Omni::Catalogue::Outbound.new(conversation_config(conversation)).build(send_params)
          service = Omni::InboxMessageService.new(account: current_workspace, user: current_omni_user,
                                                  role: current_workspace_role, request: request)
          message = service.create_catalogue_message!(conversation, content: content, content_attributes: attributes)
          serializer = Omni::InboxSerializer.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
          render json: { message: serializer.serialize_message(message) }, status: :created
        end

        private

        def send_params
          sections = params[:sections].is_a?(Array) ? params[:sections].grep(ActionController::Parameters) : []
          { kind: params[:kind], body: params[:body], header: params[:header],
            sections: sections.map { |section| section.permit(:title, retailer_ids: []).to_h } }
        end

        def channel_config
          Omni::ChannelConfig.for_account(current_workspace.id).includes(inbox: :channel).find(params[:id])
        end

        def find_conversation!
          Omni::InboxQueryService.new(account: current_workspace, user: current_omni_user, role: current_workspace_role,
                                      params: params).accessible_relation.includes(:contact, inbox: :channel).find(params[:id])
        end

        def conversation_config(conversation)
          Omni::ChannelConfig.find_by(account_id: current_workspace.id, inbox_id: conversation.inbox_id)
        end

        def render_catalogue(config)
          render json: { catalogue: Omni::Catalogue.view(config) }
        end

        def audit(action, config, metadata)
          Omni::AuditLog.record!(action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
                                 target_type: 'Omni::ChannelConfig', target_id: config.id, metadata: metadata, request: request)
        end
      end
    end
  end
end
