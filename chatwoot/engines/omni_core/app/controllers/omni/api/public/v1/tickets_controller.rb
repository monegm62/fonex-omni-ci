# frozen_string_literal: true

module Omni
  module Api
    module Public
      module V1
        class TicketsController < BaseController
          def index
            show_page(tickets.where(query.slice('status', 'contact_id', 'conversation_id')), :ticket)
          end

          def show
            show_record(tickets.find(params[:id]))
          end

          def create
            write(:created) { Omni::TicketService.new(**service_context).create!(fields) }
          end

          private

          def tickets
            Omni::Ticket.for_account(account.id)
          end

          def fields
            Omni::PublicApi::Fields.check!(account.id, 'ticket', body['custom_attributes'])
            check_link!('conversation_id', ::Conversation)
            check_link!('contact_id', ::Contact)
            body.except('type', 'description').symbolize_keys
                .merge(ticket_type: body['type'], description_html: description, due_at: due_at)
          end

          def check_link!(field, model)
            return if body[field].nil? || model.exists?(id: body[field], account_id: account.id)

            raise Omni::PublicApi::Error.invalid(field, 'unknown')
          end

          # Plain text in, so nothing the caller writes is ever markup.
          def description
            ERB::Util.html_escape(body['description'].to_s).split("\n").map { |line| "<p>#{line}</p>" }.join
          end

          def due_at
            Time.iso8601(body['due_at']) if body['due_at']
          rescue ArgumentError
            raise Omni::PublicApi::Error.invalid('due_at', 'invalid')
          end
        end
      end
    end
  end
end
