# frozen_string_literal: true

module Omni
  # The product never calls the outside hub of the base code: no version check, registration, telemetry
  # or push relay. Prepended on ChatwootHub, so no caller can reach the network through it.
  module NoOutsideHub
    def sync_with_hub(refresh_billing: false); end

    def register_instance(_company_name, _owner_name, _owner_email); end

    def send_push(_fcm_options); end

    def send_push_with_response(_fcm_options)
      raise StandardError, 'The outside push relay is turned off in this product'
    end

    def emit_event(_event_name, _event_data); end
  end
end
