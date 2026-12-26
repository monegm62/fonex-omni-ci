# frozen_string_literal: true

module Omni
  module Api
    module V1
      # How long the company keeps its messages. Admin only, also while the company is suspended or closed.
      class MessageRetentionController < BaseController
        include Omni::OpenWhileClosed

        COUNT_LIMIT = '5s'

        before_action -> { require_role!('admin') }

        def show
          render json: { message_retention: serialize(retention) }
        end

        # How many messages are older than this time today. nil: too many to count while somebody waits.
        def preview
          return invalid_months unless months

          render json: { messages: count_older_than(retention.cutoff(months: months)) }
        end

        def update
          return invalid_months unless months

          retention.change!(months, actor: current_omni_user, request: request)
          show
        end

        def take_back
          return show if retention.take_back!(actor: current_omni_user, request: request)

          render json: { error: 'nothing_to_take_back', message: 'The new time already applies' }, status: :unprocessable_entity
        end

        private

        def retention
          @retention ||= Omni::MessageRetention.for_account(current_workspace.id)
        end

        def months
          number = Integer(params[:months].to_s, 10, exception: false)
          number if Omni::MessageRetention::CHOICES.include?(number)
        end

        def invalid_months
          render json: { error: 'invalid_months', message: 'Choose one of the offered times' }, status: :unprocessable_entity
        end

        def count_older_than(cutoff)
          return 0 if cutoff.nil?

          ::ActiveRecord::Base.transaction(requires_new: true) do
            ::ActiveRecord::Base.connection.execute("SET LOCAL statement_timeout = '#{COUNT_LIMIT}'")
            ::Message.unscoped.where(account_id: current_workspace.id, created_at: ...cutoff).count
          end
        rescue ::ActiveRecord::QueryCanceled
          nil
        end

        def serialize(row)
          { months: row.current_months, **row.waiting_time, choices: Omni::MessageRetention::CHOICES,
            on: Omni::Installation.message_cleanup_on? }
        end
      end
    end
  end
end
