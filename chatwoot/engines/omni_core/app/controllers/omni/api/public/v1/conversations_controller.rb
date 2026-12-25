# frozen_string_literal: true

module Omni
  module Api
    module Public
      module V1
        class ConversationsController < BaseController
          def index
            show_page(conversations.where(query.slice('status', 'contact_id')), :conversation)
          end

          def show
            show_record(conversation)
          end

          def labels
            write(:ok) do
              known = Omni::ConversationLabel.for_account(account.id).where(slug: body['labels']).pluck(:slug)
              raise Omni::PublicApi::Error.invalid('labels', 'unknown') if (body['labels'] - known).any?

              Omni::InboxActionService.new(**service_context).update_labels!(conversation, slugs: known)
            end
          end

          private

          def conversations
            ::Conversation.where(account_id: account.id).includes(:inbox)
          end

          def conversation
            conversations.find(params[:id])
          end
        end
      end
    end
  end
end
