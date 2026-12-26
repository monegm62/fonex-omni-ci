# frozen_string_literal: true

module Omni
  module StoreEvents
    # What happens to a stored event: the order is recorded, waiting cart reminders are stopped, and the
    # workspace's rule decides whether and when a message goes.
    class Processor
      # Taken from an earlier event of the same order when this one lacks it.
      FILLED = %w[phone name email language total currency items tracking_number tracking_link].freeze

      def initialize(event)
        @event = event
      end

      def call
        recipient = @event.with_lock do
          case @event.status
          when 'received' then accept
          when 'waiting' then deliver
          end
        end
        # After the commit, so the job finds the row.
        Omni::StoreMessageJob.perform_later(recipient.id) if recipient.is_a?(Omni::CampaignRecipient)
      end

      private

      def accept
        return forget if erased_order?
        return skip('switched_off') unless Omni::StoreEvents.enabled?(@event.account_id)

        return Omni::StoreEvents::CartStop.completed(@event) if @event.event_type == 'cart_completed'

        record_order if Omni::StoreEventRule::ORDER_EVENTS.include?(@event.event_type)
        return skip('rule_off') unless rule&.enabled

        wait_or_deliver
      end

      # A number taken from an earlier event is brought to E.164 too, as intake does.
      def normalize_phone
        data = @event.data
        phone = Omni::StoreEvents::Intake.e164(@event.account_id, data['phone'])
        return if phone == data['phone']

        data['phone'] = phone
        @event.data = data
        @event.save!
      end

      def record_order
        fill_from_earlier
        normalize_phone
        Omni::StoreEvents::CartStop.superseded(@event)
        Omni::StoreEvents::OrderRecorder.call(@event)
        Omni::StoreEvents::CartStop.ordered(@event)
      end

      def wait_or_deliver
        due = @event.occurred_at + rule.wait_minutes.minutes
        return deliver unless due.future?

        @event.update!(status: 'waiting', due_at: due)
        Omni::StoreEventJob.set(wait_until: due).perform_later(@event.id)
      end

      def deliver
        return skip('switched_off') unless Omni::StoreEvents.enabled?(@event.account_id)
        return skip('rule_off') unless rule&.enabled

        Omni::StoreEvents::Sender.new(@event, rule).call
      end

      def rule
        @rule ||= Omni::StoreEventRule.find_by(account_id: @event.account_id, event_type: @event.event_type)
      end

      # The customer of this order was erased: what the store still sends about it is not kept.
      def erased_order?
        return false if @event.order_ref.blank?

        store = { store_connection_id: @event.store_connection_id }
        return true if Omni::StoreEvent.exists?(**store, order_ref: @event.order_ref, reason: 'erased')

        platform = @event.store_connection.platform
        orders = Omni::SalesOrder.where(account_id: @event.account_id,
                                        source_platform: [platform, "#{platform}-#{@event.store_connection_id}"],
                                        external_order_id: [@event.order_ref, @event.order_number].compact_blank)
        orders.where("metadata ->> 'erased' = 'true'").exists?(["metadata ->> 'store_connection_id' = ?", @event.store_connection_id.to_s])
      end

      def forget
        @event.update!(encrypted_payload: nil, phone_hmac: nil, email_hmac: nil, status: 'skipped', reason: 'erased')
        nil
      end

      def skip(reason)
        @event.skip!(reason)
        nil
      end

      def fill_from_earlier
        data = @event.data
        earlier_events.each do |other|
          known = other.data
          FILLED.each { |key| data[key] = known[key] if data[key].blank? }
          data['order_number'] ||= other.order_number
        end
        # The number on the parcel, only when nothing says who bought it.
        shipping = data.delete('shipping_phone')
        data['phone'] = data['phone'].presence || shipping
        @event.order_number ||= data['order_number']
        @event.data = data
        @event.save!
      end

      def earlier_events
        return [] if @event.order_ref.blank?

        Omni::StoreEvent.where(store_connection_id: @event.store_connection_id, order_ref: @event.order_ref)
                        .where.not(id: @event.id).where.not(encrypted_payload: nil).order(id: :desc).limit(5)
      end
    end
  end
end
