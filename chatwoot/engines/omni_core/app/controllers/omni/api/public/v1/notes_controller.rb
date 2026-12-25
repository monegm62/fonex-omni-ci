# frozen_string_literal: true

module Omni
  module Api
    module Public
      module V1
        class NotesController < BaseController
          def create
            write(:created) do
              conversation = ::Conversation.where(account_id: account.id).find(params[:id])
              Omni::InboxMessageService.new(**service_context)
                                       .create_message!(conversation, params: { mode: 'note', content: body['text'] })
            end
          end
        end
      end
    end
  end
end
