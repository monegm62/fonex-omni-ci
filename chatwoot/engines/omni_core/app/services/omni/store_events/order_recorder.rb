# frozen_string_literal: true

module Omni
  module StoreEvents
    # Puts a store's order into the existing sales orders (reports, Customer 360), one row per order.
    class OrderRecorder
      def self.call(event) = new(event).call

      def initialize(event)
        @event = event
        @connection = event.store_connection
        @data = event.data
      end

      def call
        return if @event.order_ref.blank?

        order = existing
        order ? update(order) : create
      rescue Omni::SalesOrderUpsertService::ValidationError, ActiveRecord::RecordInvalid => e
        Rails.logger.warn("[Omni::StoreEvents::OrderRecorder] event_id=#{@event.id} error=#{e.class}")
      end

      private

      def account_orders = Omni::SalesOrder.where(account_id: @event.account_id)

      # The store's own row, or one the company's system posted through the sales API.
      def existing
        rows = account_orders.where(external_order_id: [@event.order_ref, @event.order_number].compact_blank.uniq,
                                    source_platform: [@connection.platform, own_platform, 'api']).order(:id).to_a
        rows.find { |row| row.metadata.to_h['store_connection_id'] == @connection.id } ||
          rows.find { |row| row.metadata.to_h['store_connection_id'].blank? }
      end

      def own_platform = "#{@connection.platform}-#{@connection.id}"

      # Two stores of one platform can use the same order numbers.
      def source_platform
        taken = account_orders.exists?(source_platform: @connection.platform, external_order_id: @event.order_ref)
        taken ? own_platform : @connection.platform
      end

      def create
        params = {
          external_order_id: @event.order_ref, source_platform: source_platform, status: status || 'confirmed',
          ordered_at: @event.occurred_at.iso8601, contact_id: contact_id,
          metadata: { 'store_connection_id' => @connection.id, 'order_number' => @event.order_number }.compact
        }.merge(money).compact
        Omni::SalesOrderUpsertService.new(account: @connection.account, params: params, auth_mode: 'store_webhook').call
      end

      def update(order)
        changes = money
        changes[:status] = status if status
        changes[:contact_id] = contact_id if order.contact_id.nil?
        order.update!(changes.compact)
      end

      # Only a cancellation changes the state of an order already on record.
      def status = ('cancelled' if @event.event_type == 'order_cancelled')

      def money
        total = BigDecimal(@data['total'].to_s, exception: false)
        currency = @data['currency'].to_s.upcase
        out = {}
        out[:amount_cents] = (total * 100).round if total && !total.negative?
        out[:currency] = currency if currency.match?(/\A[A-Z]{3}\z/)
        out
      end

      def contact_id
        return if @data['phone'].blank?

        ::Contact.where(account_id: @event.account_id, phone_number: @data['phone']).order(:id).pick(:id)
      end
    end
  end
end
