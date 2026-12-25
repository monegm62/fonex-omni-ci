# frozen_string_literal: true

module Omni
  # Merges one contact into another in one transaction, on a person's order only. Chatwoot's
  # ContactMergeAction is not reused: it drops survey responses, call and campaign rows and labels,
  # ignores a failed update before it destroys the contact, and lets an empty string beat a value.
  class ContactMerger
    class Error < StandardError; end

    # Tables without a model in this edition.
    class Call < ::ActiveRecord::Base
      self.table_name = 'calls'
    end

    class LegacyCampaignRecipient < ::ActiveRecord::Base
      self.table_name = 'campaign_recipients'
    end

    def initialize(account:, user:, request: nil)
      @account = account
      @user = user
      @request = request
      @identities = Omni::ContactIdentities.new(account: account)
    end

    def merge!(keep_id:, other_id:)
      raise Error, 'A contact cannot be merged with itself' if keep_id == other_id

      record, keep = ::ActiveRecord::Base.transaction { merge_locked(keep_id, other_id) }
      Rails.configuration.dispatcher.dispatch(::Events::Types::CONTACT_MERGED, Time.zone.now, contact: keep)
      # What a message arriving during the merge saved against the removed contact.
      Omni::ContactMergeSweepJob.set(wait: 1.minute).perform_later(record.id)
      keep
    end

    # Also run by the sweep, so it only ever moves what still points at `from`.
    def move_references(from, to)
      {
        'conversations' => move_conversations(from, to),
        'contact_inboxes' => move(::ContactInbox.where(contact_id: from), contact_id: to),
        'messages' => move(::Message.where(account_id: @account.id, sender_type: 'Contact', sender_id: from), sender_id: to),
        'notes' => move(::Note.where(account_id: @account.id, contact_id: from), contact_id: to),
        'csat_survey_responses' => move(::CsatSurveyResponse.where(account_id: @account.id, contact_id: from), contact_id: to),
        'tickets' => move(Omni::Ticket.for_account(@account.id).where(contact_id: from), contact_id: to),
        'sales_orders' => move(Omni::SalesOrder.where(account_id: @account.id, contact_id: from), contact_id: to),
        'calls' => move(Call.where(account_id: @account.id, contact_id: from), contact_id: to),
        'ticket_saved_filters' => move_saved_filters(from, to)
      }.merge(move_legacy_campaign_recipients(from, to))
    end

    private

    def merge_locked(keep_id, other_id)
      locked = @account.contacts.where(id: [keep_id, other_id]).order(:id).lock.to_a.index_by(&:id)
      keep = locked[keep_id]
      other = locked[other_id]
      raise ::ActiveRecord::RecordNotFound unless keep && other

      busy = Omni::PrivacyRequest.open_for?('contact', locked.keys)
      raise Error, 'Personal data of one of these contacts is being exported or erased' if busy
      raise Error, 'One of these contacts was erased' if [keep, other].any?(&:omni_erased?)

      attributes = Omni::ContactMergePlan.new(keep: keep, other: other).attributes
      attributes['phone_number'] = @identities.normalize(attributes['phone_number']) || attributes['phone_number']
      snapshot = snapshot_of(keep, other)

      carry_marketing_refusals([keep, other])
      moved = move_references(other.id, keep.id)
      carry_over(keep, other)
      destroy_emptied!(other)
      keep.update!(attributes)

      record = Omni::ContactMerge.create!(
        account_id: @account.id, removed_contact_id: other_id, surviving_contact_id: keep_id,
        user_id: @user.id, snapshot: snapshot, moved: moved
      )
      audit!(record)
      [record, keep]
    end

    def snapshot_of(keep, other)
      { 'contact' => other.attributes.merge('labels' => other.label_list.to_a),
        'survivor_before' => keep.attributes.merge('labels' => keep.label_list.to_a) }
    end

    def carry_over(keep, other)
      keep.update_labels(keep.label_list.to_a | other.label_list.to_a)
      unless keep.avatar.attached?
        ::ActiveStorage::Attachment.where(record_type: 'Contact', record_id: other.id, name: 'avatar')
                                   .update_all(record_id: keep.id)
      end
      Omni::ContactDuplicateRejection.rejected_with(other.id).each do |id|
        Omni::ContactDuplicateRejection.reject!(@account.id, keep.id, id)
      end
      Omni::ContactMerge.where(surviving_contact_id: other.id)
                        .update_all(surviving_contact_id: keep.id)
      Omni::PrivacyHold.follow!(other.id, keep.id)
    end

    # Everything has moved. Saying so keeps `dependent: :destroy_async` from queuing a row that
    # an arriving message added since.
    def destroy_emptied!(contact)
      fresh = ::Contact.find(contact.id)
      %i[conversations contact_inboxes csat_survey_responses messages notes].each { |name| fresh.association(name).target = [] }
      fresh.destroy!
    end

    def move(scope, changes)
      ids = scope.pluck(:id)
      scope.model.where(id: ids).update_all(changes) if ids.any?
      ids
    end

    # One by one, so open screens are told the contact changed.
    def move_conversations(from, to)
      ::Conversation.where(account_id: @account.id, contact_id: from).to_a.map do |conversation|
        conversation.update!(contact_id: to)
        conversation.id
      end
    end

    def move_saved_filters(from, to)
      Omni::TicketSavedFilter.for_account(@account.id).where("filters ->> 'contact_id' = ?", from.to_s).map do |filter|
        filter.update_columns(filters: filter.filters.merge('contact_id' => to.to_s))
        filter.id
      end
    end

    # One row per campaign and contact: where both have one, the survivor's stays.
    def move_legacy_campaign_recipients(from, to)
      mine = LegacyCampaignRecipient.where(account_id: @account.id, contact_id: from)
      twice = mine.where(campaign_id: LegacyCampaignRecipient.where(contact_id: to).select(:campaign_id))
      dropped = twice.map(&:attributes)
      twice.delete_all
      { 'campaign_recipients' => move(mine, contact_id: to), 'campaign_recipients_dropped' => dropped }
    end

    # An opt-out or a block of either contact covers every number of the one that stays.
    def carry_marketing_refusals(contacts)
      phone_hmacs, bsuid_hmacs = identity_hashes(contacts)
      opt_outs = Omni::CampaignOptOut.for_account(@account.id)
      if opt_outs.where(phone_hmac: phone_hmacs).or(opt_outs.where(bsuid_hmac: bsuid_hmacs)).exists?
        phone_hmacs.each do |hmac|
          opt_outs.create_with(source: 'manual').find_or_create_by!(phone_hmac: hmac)
          Omni::MarketingConsent.withdraw_for_phone!(account_id: @account.id, phone_hmac: hmac)
        end
        bsuid_hmacs.each { |hmac| opt_outs.create_with(source: 'manual').find_or_create_by!(bsuid_hmac: hmac) }
      end
      carry_blocks(phone_hmacs, bsuid_hmacs)
    end

    # 130403: the person blocked the business on WhatsApp.
    def carry_blocks(phone_hmacs, bsuid_hmacs)
      blocks = Omni::CampaignCooldown.for_account(@account.id).active.where(reason_code: '130403')
      return unless blocks.where(phone_hmac: phone_hmacs).or(blocks.where(bsuid_hmac: bsuid_hmacs)).exists?

      phone_hmacs.each { |hmac| Omni::CampaignCooldown.record_block!(account_id: @account.id, phone_hmac: hmac) }
      bsuid_hmacs.each { |hmac| Omni::CampaignCooldown.record_block!(account_id: @account.id, bsuid_hmac: hmac) }
    end

    def identity_hashes(contacts)
      raw = contacts.flat_map do |contact|
        [contact.phone_number, *Array(contact.additional_attributes['other_phone_numbers']), *@identities.whatsapp_sources(contact)]
      end
      bsuids, phones = raw.compact_blank.map { |value| value.delete_prefix('whatsapp:') }
                          .partition { |value| value.match?(RegexHelper::WHATSAPP_BSUID_REGEX) }
      phones += phones.filter_map { |value| @identities.normalize(value) }
      [phones.filter_map { |value| Omni::PhoneHmac.for_phone(value) }.uniq,
       bsuids.filter_map { |value| Omni::PhoneHmac.for_bsuid(value) }.uniq]
    end

    def audit!(record)
      Omni::AuditLog.record!(
        action: 'contact.merged', actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Contact', target_id: record.surviving_contact_id, request: @request,
        metadata: { merge_id: record.id, removed_contact_id: record.removed_contact_id,
                    moved: record.moved.transform_values(&:size) }
      )
    end
  end
end
