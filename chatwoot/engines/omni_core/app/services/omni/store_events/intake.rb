# frozen_string_literal: true

module Omni
  module StoreEvents
    # Stores one verified delivery once, as the common event, and queues the work.
    module Intake
      TYPES = [*Omni::StoreEventRule::EVENTS, 'cart_completed'].freeze

      class << self
        # :stored or :duplicate. Nothing but the insert: the request must be answered at once.
        def call(connection:, adapter:, body:)
          data = Omni::StoreEvents::Adapters.event(adapter, connection, body)
          event = build(connection, adapter.dedupe_key(body), clean(connection, data))
          event.save!
          Omni::StoreEventJob.perform_later(event.id) if event.status == 'received'
          :stored
        rescue ActiveRecord::RecordNotUnique
          :duplicate
        end

        # E.164 with the workspace's country, or nil.
        def e164(account_id, phone)
          return if phone.blank?

          setting = Omni::WorkspaceSetting.find_by(account_id: account_id) || Omni::WorkspaceSetting.new
          Omni::CampaignPhoneNormalizer.normalize(phone, default_country: setting.resolved_campaign_settings[:default_country])
        end

        private

        def build(connection, dedupe_key, data)
          type = data['type'].to_s.truncate(60)
          event = Omni::StoreEvent.new(
            account_id: connection.account_id, store_connection: connection, dedupe_key: dedupe_key, event_type: type,
            order_ref: data['order_ref'], order_number: data['order_number'], cart_ref: data['cart_ref'],
            occurred_at: data['occurred_at'] || Time.current
          )
          keep(event, type, data)
          event
        end

        # Unknown types are kept and ignored, without the customer's data.
        def keep(event, type, data)
          return event.assign_attributes(status: 'ignored', reason: 'unknown_type') unless TYPES.include?(type)

          event.data = data.except('type', 'order_ref', 'cart_ref', 'occurred_at')
        end

        def clean(connection, data)
          data = data.to_h
          %w[order_ref order_number cart_ref].each { |key| data[key] = data[key].to_s.strip.truncate(120).presence }
          data['phone'] = e164(connection.account_id, data['phone']) if TYPES.include?(data['type'])
          data['total'] = sane_total(data['total'])
          data
        end

        def sane_total(value)
          number = Float(value.to_s, exception: false)
          value if number&.finite? && number.between?(0, Omni::StoreEvents::Limits::MAX_TOTAL)
        end
      end
    end
  end
end
