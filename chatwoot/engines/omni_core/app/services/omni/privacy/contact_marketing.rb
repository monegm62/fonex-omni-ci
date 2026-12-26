# frozen_string_literal: true

module Omni
  module Privacy
    # The part of a contact's export that is kept by number: campaign messages, consents and store events.
    class ContactMarketing
      def initialize(account, contact, conversations)
        @account = account
        @conversations = conversations
        @identity = ContactIdentity.new(contact).to_h
      end

      def lists
        { 'campaign_messages' => campaign_messages, 'marketing_choices' => consents + refusals, 'store_events' => store_events }
      end

      private

      def campaign_messages
        all = Omni::CampaignRecipient.for_account(@account.id)
        rows = all.where(phone_hmac: @identity['phone_hashes']).or(all.where(bsuid_hmac: @identity['bsuid_hashes']))
                  .or(all.where(conversation_id: @conversations.select(:id)))
        rows.includes(:campaign).order(:id).map do |row|
          row.slice(:phone_e164, :variables, :status, :sent_at, :delivered_at, :read_at, :replied_at).merge(campaign: row.campaign&.name)
        end
      end

      def consents
        hashes = @identity.values_at('phone_hashes', 'bsuid_hashes').flatten
        Omni::MarketingConsent.for_account(@account.id).where(phone_hmac: hashes).order(:id).map do |row|
          { kind: 'consent', category: row.category, source: row.source, wording: row.wording, at: row.given_at,
            withdrawn_at: row.withdrawn_at }
        end
      end

      def refusals
        all = Omni::CampaignOptOut.for_account(@account.id)
        all.where(phone_hmac: @identity['phone_hashes']).or(all.where(bsuid_hmac: @identity['bsuid_hashes'])).order(:id).map do |row|
          { kind: 'refusal', category: nil, source: row.source, wording: nil, at: row.created_at, withdrawn_at: nil }
        end
      end

      def store_events
        all = Omni::StoreEvent.where(account_id: @account.id)
        rows = all.where(phone_hmac: @identity['phone_hashes']).or(all.where(email_hmac: @identity['email_hashes']))
        rows.order(:id).map { |row| row.slice(:event_type, :order_ref, :occurred_at, :data) }
      end
    end
  end
end
