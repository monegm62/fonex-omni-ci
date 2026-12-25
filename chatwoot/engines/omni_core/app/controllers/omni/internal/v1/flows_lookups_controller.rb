# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # GET /flows/lookups/{kind}: the choices the flow editor offers.
      class FlowsLookupsController < FlowsBaseController
        KINDS = %w[workgroups agents channels labels templates].freeze
        LIMIT = 500

        def show
          kind = params[:kind].to_s
          return render_error('not_found', 'No such lookup', :not_found) unless KINDS.include?(kind)

          render json: { items: send(kind).map { |id, name| { id: id, name: name } } }
        end

        private

        def workgroups
          Omni::Workgroup.for_account(service_account_id).order(:name).limit(LIMIT).pluck(:id, :name)
        end

        def agents
          ids = Omni::WorkspaceMembership.active.where(account_id: service_account_id).select(:user_id)
          ::User.where(id: ids).order(:name).limit(LIMIT).pluck(:id, :name)
        end

        # The ids dispatch sends as inbox_channel_id (NEW_MESSAGE trigger values).
        def channels
          scope = Omni::ChannelConfig.for_account(service_account_id).where(channel_kind: Omni::InboundDispatcher::CHANNELS.keys)
          scope.includes(:inbox).order(:id).limit(LIMIT).map { |config| [config.id, config.inbox.name] }
        end

        def labels
          Omni::ConversationLabel.for_account(service_account_id).ordered.limit(LIMIT).pluck(:id, :title)
        end

        # What send_template accepts: approved utility templates of the workspace's numbers.
        def templates
          all = ::Channel::Whatsapp.where(account_id: service_account_id).flat_map { |channel| Array(channel.message_templates) }
          usable = all.select { |t| t['status'].to_s.casecmp?('approved') && t['category'].to_s.casecmp?('utility') }
          usable.map { |t| [t['name'], "#{t['name']} (#{t['language']})"] }.uniq.first(LIMIT)
        end
      end
    end
  end
end
