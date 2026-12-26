# frozen_string_literal: true

module Omni
  module Api
    module Public
      module V1
        # Every call of the public API: who is calling (Omni::PublicApi::Access, before the router answers),
        # what the key may do and which fields it may send (Omni::PublicApi::Contract). A controller below
        # only reads `query`, `body` and records of `account`; it never touches `params` for anything but ids.
        class BaseController < ActionController::API
          JSON_TYPE = 'application/json'
          READ_PERMISSIONS = { contact: 'contacts:read', conversation: 'conversations:read', message: 'messages:read',
                               ticket: 'tickets:read' }.freeze

          # The last one that matches wins.
          rescue_from StandardError, with: :internal_error
          rescue_from(ActiveRecord::LockWaitTimeout, ActiveRecord::Deadlocked, ActiveRecord::QueryCanceled) { busy }
          rescue_from(ActiveRecord::RecordNotFound) { refuse(:not_found, 'not_found', 'Not found') }
          rescue_from(ActiveRecord::RecordNotUnique) { refuse(:conflict, 'conflict', 'Another call stored the same value') }
          rescue_from(ActiveRecord::RecordInvalid) { |e| invalid_record(e.record) }
          rescue_from(Omni::PublicApi::Error) { |e| refuse(e.status, e.code, e.message, e.details) }
          rescue_from(Omni::ContactService::ValidationError, Omni::TicketService::ValidationError,
                      Omni::InboxMessageService::ValidationError) { |e| refuse(:unprocessable_entity, 'invalid_request', e.message) }

          before_action :let_in
          before_action :check_permission, except: :unknown
          before_action :check_input, except: :unknown

          # Any other path or method under /public/v1.
          def unknown
            refuse(:not_found, 'not_found', 'Not found')
          end

          private

          attr_reader :query, :body

          delegate :api_key, :setting, to: :access, private: true

          def access
            Omni::PublicApi::Access.of(request)
          end

          def account
            @account ||= api_key.account
          end

          def operation
            @operation ||= Omni::PublicApi::Contract.operation("#{controller_name}_#{action_name}")
          end

          def let_in
            response.headers.merge!(access.rate.headers)
            response.set_header('Cache-Control', 'no-store')
            case access.refusal
            when :unauthorized
              response.set_header('WWW-Authenticate', 'Bearer')
              refuse(:unauthorized, 'unauthorized', 'The API key is missing or not valid')
            when :rate_limited then refuse(:too_many_requests, 'rate_limited', 'Too many requests')
            else request.env[Omni::ApiActor::ENV_KEY] = actor
            end
          end

          def check_permission
            return if api_key.can?(operation.permission)

            refuse(:forbidden, 'forbidden', "The API key does not have the permission #{operation.permission}")
          end

          def check_input
            input = Omni::PublicApi::Input.new(operation)
            @query = input.query(request.query_parameters)
            return if operation.body.nil?
            return refuse(:content_too_large, 'too_large', 'The body is larger than 64 KB') if access.body_too_large?

            unless request.media_type == JSON_TYPE
              return refuse(:unsupported_media_type, 'unsupported_media_type', "Send the body as #{JSON_TYPE}")
            end

            @body = input.body(access.raw_body)
            @idempotency = idempotency if operation.idempotent
          end

          def idempotency
            Omni::PublicApi::Idempotency.new(
              api_key: api_key, token: request.headers[Omni::PublicApi::Contract::IDEMPOTENCY_HEADER],
              fingerprint: [request.request_method, request.path, access.raw_body].join("\n")
            )
          end

          # The block writes and gives the record. A second call with the same Idempotency-Key gets the record only.
          def write(status, &)
            record, done, replayed = @idempotency.run(Rack::Utils.status_code(status), &)
            response.set_header('Idempotent-Replayed', 'true') if replayed
            render json: { data: present(record) }, status: done
          end

          # A key that may write but not read gets the id: a write is no way around the missing permission.
          def present(record)
            kind = record.model_name.element.to_sym
            permission = kind == :message && record.private? ? 'notes:read' : READ_PERMISSIONS.fetch(kind)
            api_key.can?(permission) ? serializer.public_send(kind, record) : { id: record.id }
          end

          def show_record(record)
            render json: { data: present(record) }
          end

          def show_page(relation, kind, options = query)
            page = Omni::PublicApi::Page.new(relation, options)
            render json: { data: page.records.map { |record| serializer.public_send(kind, record) }, next_cursor: page.next_cursor }
          end

          def serializer
            @serializer ||= Omni::PublicApi::Serializer.new(setting, can: api_key.method(:can?))
          end

          def actor
            @actor ||= Omni::ApiActor.new(api_key)
          end

          # What the services of the product take. The key's own permission was checked above.
          def service_context
            { account: account, user: actor, role: 'agent', request: request }
          end

          def refuse(status, code, message, details = nil)
            error = { code: code, message: message, details: details, request_id: request.request_id }
            render json: { error: error.reject { |key, value| key == :details && value.blank? } }, status: status
          end

          def over_limit(limit, code, message)
            response.headers.merge!(limit.headers)
            Omni::PublicApi::Error.new(code, message, status: :too_many_requests)
          end

          def busy
            response.set_header('Retry-After', '1')
            refuse(:service_unavailable, 'busy', 'Try again in a moment, with the same Idempotency-Key')
          end

          def invalid_record(record)
            details = record.errors.map do |error|
              { field: error.attribute.to_s, code: error.type.is_a?(Symbol) ? error.type.to_s : 'invalid' }
            end
            refuse(:unprocessable_entity, 'invalid_request', 'Some fields are not valid', details.uniq)
          end

          # Only the kind of the error is written down: its text can hold a value the caller sent.
          def internal_error(error)
            where = Array(error.backtrace).first(5).join(' | ')
            Rails.logger.error("[Omni::PublicApi] #{error.class} request_id=#{request.request_id} #{where}")
            refuse(:internal_server_error, 'internal_error', 'Something went wrong on our side')
          end
        end
      end
    end
  end
end
