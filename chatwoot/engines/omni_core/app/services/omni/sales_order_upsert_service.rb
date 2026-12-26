# frozen_string_literal: true

module Omni
  class SalesOrderUpsertService
    MAX_METADATA_BYTES = 16_384
    NON_NEG_INT_REGEX = /\A\d+\z/

    class ValidationError < StandardError; end

    def initialize(account:, params:, actor_user: nil, auth_mode: 'api', request: nil)
      @account = account
      @params = params
      @actor_user = actor_user
      @auth_mode = auth_mode
      @request = request
    end

    def call
      validate_inputs!
      refs = resolve_tenant_references!
      order, created = upsert_with_retry!(refs)
      record_audit!(order)
      [order, created]
    end

    private

    def validate_inputs!
      validate_amount_cents!
      validate_currency!
      validate_metadata_size!
    end

    def validate_amount_cents!
      return unless @params.key?(:amount_cents)

      raw = @params[:amount_cents]
      valid = raw.is_a?(Integer) ? raw >= 0 : NON_NEG_INT_REGEX.match?(raw.to_s.strip)
      raise ValidationError, 'amount_cents must be a non-negative integer' unless valid
    end

    def validate_currency!
      return if @params[:currency].blank?

      code = @params[:currency].to_s.strip.upcase
      raise ValidationError, 'currency must be a 3-letter ISO-4217 code' unless /\A[A-Z]{3}\z/.match?(code)
    end

    def validate_metadata_size!
      return unless @params.key?(:metadata)

      meta = @params[:metadata]
      raise ValidationError, 'metadata must be a JSON object' unless meta.is_a?(Hash) || meta.respond_to?(:to_h)
      raise ValidationError, 'metadata exceeds 16 KB limit' if meta.to_h.to_json.bytesize > MAX_METADATA_BYTES
    end

    def resolve_tenant_references!
      conv = lookup_conversation
      inbox_id = lookup_inbox_id(conv)
      contact_id = lookup_contact_id(conv)
      agent_id = lookup_agent_id(conv)
      { conversation_id: conv&.id, inbox_id: inbox_id, contact_id: contact_id, agent_id: agent_id }
    end

    def lookup_conversation
      return nil if @params[:conversation_id].blank?

      conv = ::Conversation.find_by(account_id: @account.id, id: @params[:conversation_id].to_i)
      raise ValidationError, 'conversation_id not found in workspace' unless conv

      conv
    end

    def lookup_inbox_id(conv)
      return conv&.inbox_id if @params[:inbox_id].blank?

      inbox = ::Inbox.find_by(account_id: @account.id, id: @params[:inbox_id].to_i)
      raise ValidationError, 'inbox_id not found in workspace' unless inbox

      inbox.id
    end

    def lookup_contact_id(conv)
      return conv&.contact_id if @params[:contact_id].blank?

      contact_id = Omni::ContactMerge.resolve(@account.id, @params[:contact_id].to_i)
      contact = ::Contact.find_by(account_id: @account.id, id: contact_id)
      raise ValidationError, 'contact_id not found in workspace' unless contact

      contact.id
    end

    def lookup_agent_id(conv)
      return conv&.assignee_id if @params[:agent_id].blank?

      uid = @params[:agent_id].to_i
      unless Omni::WorkspaceMembership.active.exists?(account_id: @account.id, user_id: uid)
        raise ValidationError, 'agent_id is not a member of this workspace'
      end

      uid
    end

    def upsert_with_retry!(refs, retried: false)
      order = Omni::SalesOrder.find_or_initialize_by(
        account_id: @account.id,
        source_platform: @params[:source_platform].presence || 'api',
        external_order_id: @params[:external_order_id].to_s.strip
      )
      apply_attributes(order, refs)
      raise ValidationError, order.errors.full_messages.join(', ') unless order.save

      [order, order.previously_new_record?]
    rescue ActiveRecord::RecordNotUnique
      raise if retried

      upsert_with_retry!(refs, retried: true)
    end

    def apply_attributes(order, refs)
      order.status = @params[:status].presence || order.status || 'confirmed'
      order.currency = (@params[:currency].presence || order.currency || 'USD').to_s.strip.upcase
      order.amount_cents = @params[:amount_cents].to_i if @params.key?(:amount_cents)
      order.campaign_ref = @params[:campaign_ref] if @params.key?(:campaign_ref)
      order.ordered_at = parse_ordered_at(@params[:ordered_at]) || order.ordered_at || Time.current
      # The customer of this order was erased: its amounts may change, nothing about the person comes back.
      return if order.metadata.to_h['erased']

      order.metadata = @params[:metadata].to_h if @params.key?(:metadata)
      order.assign_attributes(refs)
    end

    def parse_ordered_at(raw)
      return nil if raw.blank?

      Time.zone.parse(raw.to_s)
    rescue ArgumentError
      nil
    end

    def record_audit!(order)
      Omni::AuditLog.record!(
        action: 'sales_order.upserted',
        actor_user_id: @actor_user&.id,
        account_id: @account.id,
        target_type: 'Omni::SalesOrder',
        target_id: order.id,
        metadata: {
          external_order_id: order.external_order_id,
          source_platform: order.source_platform,
          status: order.status,
          amount_cents: order.amount_cents,
          auth_mode: @auth_mode
        },
        request: @request
      )
    end
  end
end
