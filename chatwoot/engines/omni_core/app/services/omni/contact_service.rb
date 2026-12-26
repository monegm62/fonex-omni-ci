# frozen_string_literal: true

module Omni
  # Canonical Contact CRUD, Notes, and safe deletion over Chatwoot's `::Contact` & `::Note` (🟠 1, 🟠 3, 🟡 5).
  # Shared by Service Desk Contacts and Unified Inbox Customer 360 (`InboxActionService#update_contact!`).
  class ContactService
    class ForbiddenError < StandardError; end
    class ValidationError < StandardError; end

    EXTRA_ATTR_KEYS = %w[gender age preferred_language country city].freeze

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def create!(attrs)
      contact = @account.contacts.new(contact_type: :lead)
      ActiveRecord::Base.transaction do
        apply_contact_attrs!(contact, attrs, mode: :create)
        contact.save!
        sync_contact_tags!(contact, attrs[:tags]) if attrs.key?(:tags)
        record_audit!('contact.created', contact.id, {})
      end
      contact.reload
    rescue Omni::CustomFieldValueValidator::ValidationError => e
      raise ValidationError, e.message
    end

    def update!(contact, attrs)
      raise ValidationError, 'The data of this contact was erased' if contact.omni_erased?

      ActiveRecord::Base.transaction do
        apply_contact_attrs!(contact, attrs, mode: :update)
        contact.save!
        sync_contact_tags!(contact, attrs[:tags]) if attrs.key?(:tags)
        record_audit!('contact.updated', contact.id, {})
      end
      contact.reload
    rescue Omni::CustomFieldValueValidator::ValidationError => e
      raise ValidationError, e.message
    end

    def delete_preview(contact)
      conv_ids = @account.conversations.where(contact_id: contact.id).pluck(:id)
      {
        conversations_count: conv_ids.size,
        messages_count: conv_ids.any? ? ::Message.where(conversation_id: conv_ids).count : 0,
        tickets_count: Omni::Ticket.for_account(@account.id).where(contact_id: contact.id).count,
        is_online: online?(contact),
        has_open_conversations: open_conversations_exist?(contact),
        has_open_tickets: open_tickets_exist?(contact)
      }
    end

    # Safe contact delete (🟠 3): refuses while online or with open conversations/tickets;
    # preserves tickets with contact_id/conversation_id nullified and logs exact counts.
    def destroy!(contact)
      raise ForbiddenError, 'Only supervisors or admins can delete contacts' unless Omni::Rbac.at_least?(@role, 'supervisor')

      raise ForbiddenError, 'This contact has conversations you do not have access to' if hidden_conversations?(contact)

      refuse_for_privacy!(contact)
      preview = delete_preview(contact)
      enforce_deletable!(preview)

      contact_id = contact.id
      meta = preview.slice(:conversations_count, :messages_count, :tickets_count)
      name = contact.name
      email = contact.email

      ActiveRecord::Base.transaction do
        detach_preserved_tickets!(contact)
        contact.destroy!
        record_audit!('contact.deleted', contact_id, meta)
      end

      meta.merge(name: name, email: email, deleted: true, id: contact_id)
    end

    def create_note!(contact, content:)
      raise ValidationError, 'The data of this contact was erased' if contact.omni_erased?

      text = content.to_s.strip
      raise ValidationError, 'Note content cannot be blank' if text.blank?

      note = contact.notes.create!(account: @account, user: @user, content: text)
      record_audit!('contact.note_created', contact.id, { note_id: note.id })
      note
    end

    def destroy_note!(contact, note_id)
      note = contact.notes.find(note_id)
      unless note.user_id == @user.id || Omni::Rbac.at_least?(@role, 'supervisor')
        raise ForbiddenError, 'You can only delete your own contact notes'
      end

      nid = note.id
      note.destroy!
      record_audit!('contact.note_deleted', contact.id, { note_id: nid })
    end

    private

    def apply_contact_attrs!(contact, attrs, mode:)
      data = attrs.to_h.symbolize_keys
      contact.name = data[:name].to_s.strip if data.key?(:name)
      contact.email = data[:email].to_s.strip.downcase.presence if data.key?(:email)
      contact.phone_number = normalize_phone(data[:phone_number]) if data.key?(:phone_number)
      contact.location = data[:location].to_s.strip if data.key?(:location)
      contact.country_code = data[:country_code].to_s.strip.upcase if data.key?(:country_code)

      apply_additional_attrs(contact, data)
      apply_custom_attrs!(contact, data, mode: mode)
    end

    def apply_additional_attrs(contact, data)
      extra = (contact.additional_attributes || {}).dup
      EXTRA_ATTR_KEYS.each { |k| extra[k] = data[k.to_sym] if data.key?(k.to_sym) }
      contact.additional_attributes = extra
    end

    def apply_custom_attrs!(contact, data, mode:)
      incoming = data[:custom_attributes].is_a?(Hash) ? data[:custom_attributes] : {}
      return if mode == :update && !data.key?(:custom_attributes)

      contact.custom_attributes = Omni::CustomFieldValueValidator.new(account: @account, entity_type: 'contact')
                                                                 .validate_and_merge!(
                                                                   existing: contact.custom_attributes || {},
                                                                   incoming: incoming,
                                                                   mode: mode
                                                                 )
    end

    def normalize_phone(raw)
      str = raw.to_s.gsub(/[\s\-()]/, '').strip
      str.presence
    end

    def sync_contact_tags!(contact, raw_tags)
      clean = Array(raw_tags).map { |t| t.to_s.strip.downcase.gsub(/\s+/, '-') }.reject(&:blank?).uniq
      clean.each do |slug|
        next if @account.labels.exists?(title: slug)

        lbl = @account.labels.new(title: slug, color: '#1B2559', show_on_sidebar: true)
        lbl.save if lbl.valid?
      end
      contact.update_labels(clean)
    end

    def online?(contact)
      ::OnlineStatusTracker.get_presence(@account.id, 'Contact', contact.id).present?
    rescue StandardError
      false
    end

    def open_conversations_exist?(contact)
      @account.conversations.where(contact_id: contact.id, status: %i[open pending snoozed]).exists?
    end

    def open_tickets_exist?(contact)
      Omni::Ticket.for_account(@account.id).where(contact_id: contact.id).where.not(status: %w[resolved closed]).exists?
    end

    def refuse_for_privacy!(contact)
      raise ValidationError, 'Cannot delete a contact under a legal hold' if Omni::PrivacyHold.exists?(contact_id: contact.id)

      busy = Omni::PrivacyRequest.open_for?('contact', contact.id)
      raise ValidationError, 'Personal data of this contact is being exported or erased' if busy
      # The reports count its conversations.
      raise ValidationError, 'The data of this contact was erased' if contact.omni_erased?
    end

    # Deleting the contact deletes its conversations: a person limited to their workgroups must see them all.
    def hidden_conversations?(contact)
      return false unless Omni::WorkgroupVisibilityScope.new(account: @account, user: @user, role: @role).restricted?

      visible = Omni::InboxQueryService.new(account: @account, user: @user, role: @role).accessible_relation
      @account.conversations.where(contact_id: contact.id).where.not(id: visible.where(contact_id: contact.id).select(:id)).exists?
    end

    def enforce_deletable!(preview)
      raise ValidationError, 'Cannot delete a contact while they are online' if preview[:is_online]
      raise ValidationError, 'Cannot delete a contact with open conversations' if preview[:has_open_conversations]
      raise ValidationError, 'Cannot delete a contact with open tickets' if preview[:has_open_tickets]
    end

    def detach_preserved_tickets!(contact)
      conv_ids = @account.conversations.where(contact_id: contact.id).pluck(:id)
      Omni::Ticket.for_account(@account.id).where(contact_id: contact.id).find_each do |ticket|
        ticket.update!(contact_id: nil, conversation_id: nil)
      end
      return if conv_ids.empty?

      Omni::Ticket.for_account(@account.id).where(conversation_id: conv_ids).find_each do |ticket|
        ticket.update!(conversation_id: nil)
      end
    end

    def record_audit!(action, contact_id, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Contact', target_id: contact_id, metadata: metadata, request: @request
      )
    end
  end
end
