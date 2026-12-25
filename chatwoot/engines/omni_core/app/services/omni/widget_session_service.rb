# frozen_string_literal: true

module Omni
  class WidgetSessionService
    include Omni::Csat::WidgetSurveys

    def initialize(channel_config:, web_widget:)
      @channel_config = channel_config
      @web_widget = web_widget
    end

    def resolve_contact_inbox!(params, verified_identifier: nil, authenticated_contact_inbox: nil)
      return resolve_verified_identity!(verified_identifier, params) if verified_identifier.present?

      if authenticated_contact_inbox
        update_contact_profile!(authenticated_contact_inbox.contact, params, verified: false)
        return authenticated_contact_inbox
      end

      create_anonymous_contact_inbox!(params)
    end

    def find_open_conversation(contact_inbox)
      ::Conversation.where(
        account_id: @channel_config.account_id,
        inbox_id: @channel_config.inbox_id,
        contact_inbox_id: contact_inbox.id,
        status: %i[open pending snoozed]
      ).order(created_at: :desc).first
    end

    def create_visitor_message!(contact_inbox:, content:, locale: nil, attachment: nil)
      conversation = find_open_conversation(contact_inbox) || create_conversation!(contact_inbox, locale)
      message = ::Message.create!(
        account: @channel_config.account,
        inbox: @channel_config.inbox,
        conversation: conversation,
        sender: contact_inbox.contact,
        message_type: :incoming,
        content: content,
        content_attributes: locale.present? ? { 'visitor_locale' => locale.to_s } : {}
      )
      attach_file!(message, attachment) if attachment.present?
      message.reload
    end

    def serialize_messages(conversation)
      return [] unless conversation

      shown = conversation.messages.where(private: false, message_type: %i[incoming outgoing])
      shown.or(conversation.messages.input_csat.where(private: false))
           .order(:created_at).limit(100).map { |m| serialize_message(m) }
    end

    def serialize_message(msg)
      survey_fields(msg).merge(
        id: msg.id,
        content: msg.content,
        message_type: msg.message_type,
        sender_name: msg.sender&.try(:name) || 'Support',
        created_at: msg.created_at.iso8601,
        attachments: msg.attachments.map { |a| { id: a.id, file_type: a.file_type, data_url: a.try(:download_url) } }
      )
    end

    def serialize_contact(contact)
      attrs = contact.additional_attributes || {}
      {
        id: contact.id,
        name: contact.name,
        email: contact.email.presence || attrs['unverified_email'],
        phone_number: contact.phone_number.presence || attrs['unverified_phone']
      }
    end

    private

    def resolve_verified_identity!(verified_identifier, params)
      source_id = "id:#{verified_identifier}"
      existing = ::ContactInbox.find_by(inbox_id: @channel_config.inbox_id, source_id: source_id)
      if existing
        update_contact_profile!(existing.contact, params, verified: true)
        return existing
      end

      contact = ::Contact.find_by(account_id: @channel_config.account_id, identifier: verified_identifier) ||
                Omni::ContactMerge.survivor_for_identity(@channel_config.account_id, identifier: verified_identifier)
      if contact
        update_contact_profile!(contact, params, verified: true)
      else
        contact = build_verified_contact!(params, identifier: verified_identifier)
      end
      ::ContactInbox.create!(contact: contact, inbox: @channel_config.inbox, source_id: source_id)
    end

    def create_anonymous_contact_inbox!(params)
      contact = ::Contact.create!(
        account: @channel_config.account,
        name: params[:name].presence || 'Website Visitor',
        identifier: nil,
        additional_attributes: build_unverified_attributes({}, params)
      )
      ::ContactInbox.create!(contact: contact, inbox: @channel_config.inbox, source_id: SecureRandom.uuid)
    end

    def build_verified_contact!(params, identifier:)
      fields = verified_contact_fields(params)
      ::Contact.create!(
        account: @channel_config.account,
        name: params[:name].presence || 'Website Visitor',
        identifier: identifier,
        **fields
      )
    end

    def build_unverified_attributes(existing_attrs, params)
      attrs = (existing_attrs || {}).dup
      attrs['preferred_locale'] = params[:locale].to_s if params[:locale].present?
      email = params[:email].to_s.strip.downcase
      phone = params[:phone_number].to_s.strip
      attrs['unverified_email'] = email if email.present?
      attrs['unverified_phone'] = phone if phone.present?
      attrs
    end

    def verified_contact_fields(params, existing_attrs: {}, exclude_contact_id: nil)
      attrs = (existing_attrs || {}).dup
      attrs['preferred_locale'] = params[:locale].to_s if params[:locale].present?
      fields = {}
      %i[email phone_number].each do |field|
        assign_verified_field!(fields, attrs, field, params[field], exclude_contact_id) if params[field].present?
      end
      fields[:additional_attributes] = attrs
      fields
    end

    def assign_verified_field!(fields, attrs, field, raw_value, exclude_contact_id)
      value = field == :email ? raw_value.to_s.strip.downcase : raw_value.to_s.strip
      unverified_key = field == :email ? 'unverified_email' : 'unverified_phone'
      # A merge kept this as the second value; signing in with the old account must not promote it.
      return if Array(attrs[field == :email ? 'other_emails' : 'other_phone_numbers']).include?(value)

      if verified_field_available?(field, value, exclude_contact_id)
        fields[field] = value
      else
        attrs[unverified_key] = value
      end
    end

    def verified_field_available?(field, value, exclude_contact_id)
      regex = field == :email ? Devise.email_regexp : /\A\+[1-9]\d{1,14}\z/
      return false unless regex.match?(value)

      scope = ::Contact.where(account_id: @channel_config.account_id)
      scope = field == :email ? scope.where(::Contact.arel_table[:email].lower.eq(value)) : scope.where(phone_number: value)
      scope = scope.where.not(id: exclude_contact_id) if exclude_contact_id
      !scope.exists?
    end

    def create_conversation!(contact_inbox, locale)
      ::Conversation.create!(
        account: @channel_config.account,
        inbox: @channel_config.inbox,
        contact: contact_inbox.contact,
        contact_inbox: contact_inbox,
        additional_attributes: {
          'channel_tag' => @channel_config.tag,
          'visitor_locale' => locale.presence || 'en'
        }
      )
    end

    def update_contact_profile!(contact, params, verified:)
      existing_attrs = contact.additional_attributes || {}
      updates = if verified
                  verified_contact_fields(params, existing_attrs: existing_attrs, exclude_contact_id: contact.id)
                else
                  { additional_attributes: build_unverified_attributes(existing_attrs, params) }
                end
      updates[:name] = params[:name] if params[:name].present?
      updates.delete(:additional_attributes) if updates[:additional_attributes] == existing_attrs
      contact.update!(updates) if updates.any?
    end

    def attach_file!(message, uploaded)
      attachment = message.attachments.new(account_id: message.account_id, file_type: :file)
      attachment.file.attach(uploaded)
      attachment.save!
    end
  end
end
