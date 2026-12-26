# frozen_string_literal: true

module Omni
  module StoreEvents
    # A cart reminder is never sent after the customer ordered.
    module CartStop
      OPEN = %w[received waiting queued].freeze

      class << self
        # The order arrived: stop the reminders of the same cart or the same customer.
        def ordered(order)
          return unless order.event_type == 'order_placed' || first_sight?(order)

          open_carts(order.account_id).merge(same_customer_or_cart(order)).find_each { |cart| stop!(cart, 'ordered') }
        end

        # The platform says this cart was bought.
        def completed(event)
          if event.cart_ref.present?
            open_carts(event.account_id).where(store_connection_id: event.store_connection_id, cart_ref: event.cart_ref)
                                        .find_each { |cart| stop!(cart, 'ordered') }
          end
          event.update!(status: 'ignored', reason: 'cart_completed')
          nil
        end

        # Asked at send time too, so an order that came first (or during the wait) counts.
        def ordered_since?(cart)
          scope = Omni::StoreEvent.where(account_id: cart.account_id)
          bought = scope.where(event_type: %w[order_placed cart_completed], store_connection_id: cart.store_connection_id,
                               cart_ref: cart.cart_ref.presence || '-')
          return true if bought.exists?

          customer = customer_match(cart)
          customer.present? &&
            scope.where(event_type: 'order_placed', occurred_at: (cart.occurred_at - 1.minute)..).merge(customer).exists?
        end

        # A later stage or a cancellation makes the earlier messages of the order wrong.
        def superseded(order)
          stage = Omni::StoreEvent::STAGES[order.event_type]
          earlier = Omni::StoreEvent::STAGES.select { |_type, rank| rank < stage.to_i }.keys
          return if order.order_ref.blank? || earlier.empty?

          Omni::StoreEvent.where(store_connection_id: order.store_connection_id, order_ref: order.order_ref,
                                 event_type: earlier, status: OPEN).find_each { |event| stop!(event, 'later_event') }
        end

        # Read again under the lock: the reminder may have been queued a moment ago.
        def stop!(event, reason)
          event.with_lock do
            next unless OPEN.include?(event.status)

            if event.recipient_id
              left = Omni::CampaignRecipient.where(id: event.recipient_id, status: 'pending')
                                            .update_all(status: 'cancelled', updated_at: Time.current)
              next if left.zero? # already on its way
            end
            event.skip!(reason)
          end
        end

        private

        def open_carts(account_id)
          Omni::StoreEvent.where(account_id: account_id, event_type: 'abandoned_cart', status: OPEN)
        end

        # An order.updated for an order we never saw counts as an order arriving.
        def first_sight?(order)
          !Omni::StoreEvent.where(store_connection_id: order.store_connection_id, order_ref: order.order_ref)
                           .where.not(id: order.id).exists?
        end

        def customer_match(event)
          matches = []
          matches << Omni::StoreEvent.where(phone_hmac: event.phone_hmac) if event.phone_hmac
          matches << Omni::StoreEvent.where(email_hmac: event.email_hmac) if event.email_hmac
          matches.reduce(:or)
        end

        def same_customer_or_cart(order)
          matches = [customer_match(order)]
          if order.cart_ref.present?
            matches << Omni::StoreEvent.where(store_connection_id: order.store_connection_id, cart_ref: order.cart_ref)
          end
          matches.compact.reduce(:or) || Omni::StoreEvent.none
        end
      end
    end
  end
end
