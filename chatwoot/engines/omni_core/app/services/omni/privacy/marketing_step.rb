# frozen_string_literal: true

module Omni
  module Privacy
    # Campaign rows, uploaded lists, consents and store events are kept by number, not by contact. They are found
    # by the keyed hash of the contact's proven numbers. A refusal of marketing stays, as a hash only: without it
    # the person would get marketing again from the next list.
    class MarketingStep
      PART = 500
      EMPTY_RECIPIENT = "phone_hmac = 'erased:' || id, bsuid_hmac = NULL, phone_e164 = NULL, " \
                        'encrypted_variables = NULL, wamid = NULL, updated_at = NOW()'

      def initialize(erased, pace, final:)
        @erased = erased
        @account_id = erased.account.id
        # fetch: a missing list would read as "no number" and match the rows of other people.
        @phones, @phone_hashes, @bsuid_hashes, @email_hashes =
          %w[phones phone_hashes bsuid_hashes email_hashes].map { |key| erased.data.fetch(key) }
        @pace = pace
        @final = final
      end

      def call
        recipients
        uploads
        consents
        single_sends
        store_events
      end

      private

      def recipients
        rows = recipient_rows.where.not('phone_hmac LIKE ?', "#{ErasedSource::PREFIX}%").or(recipient_rows.where(phone_hmac: nil))
        settled = rows.where.not(status: 'sending')
        settled.in_batches(of: PART) do |part|
          part.where(status: %w[pending held]).update_all(status: 'cancelled')
          part.update_all(EMPTY_RECIPIENT)
          @pace.tick
        end
        # A message that is leaving at this moment writes its answer on the row first.
        raise Unfinished.new('omni-core', 'message_being_sent') if @final && rows.exists?
      end

      def recipient_rows
        all = Omni::CampaignRecipient.for_account(@account_id)
        all.where(phone_hmac: @phone_hashes).or(all.where(bsuid_hmac: @bsuid_hashes))
           .or(all.where(conversation_id: @erased.conversations.select(:id)))
      end

      # A list waits at most a day for its campaign.
      def uploads
        return if @phones.blank?

        Omni::CampaignAudienceUpload.for_account(@account_id).ids.each do |id|
          Omni::CampaignAudienceUpload.transaction do
            upload = Omni::CampaignAudienceUpload.lock.find_by(id: id)
            remove_from(upload) if upload
          end
          @pace.tick
        end
      end

      def remove_from(upload)
        left = upload.rows.reject { |phone, _hash, _values| @phones.include?(phone) }
        return if left.size == upload.rows.size

        first_phone, _hash, values = left.first
        upload.first_row_preview = first_phone && { 'phone_masked' => Omni::PhoneHmac.mask(first_phone), 'values' => values }
        upload.rows = left
        upload.update_columns(encrypted_rows: upload.encrypted_rows, encrypted_first_row_preview: upload.encrypted_first_row_preview,
                              valid_count: left.size)
      end

      def consents
        # A person known only by a WhatsApp user id is kept under the hash of that id (Omni::MarketingOptOutGuard).
        rows = Omni::MarketingConsent.for_account(@account_id).where(phone_hmac: @phone_hashes + @bsuid_hashes)
        rows.active.update_all(withdrawn_at: Time.current, updated_at: Time.current)
        rows.update_all(evidence_ref: nil)
      end

      # They only count towards the weekly limit.
      def single_sends
        mine = Omni::MarketingSend.where(account_id: @account_id)
        mine.where(phone_hmac: @phone_hashes).or(mine.where(bsuid_hmac: @bsuid_hashes)).in_batches(of: PART).delete_all
      end

      # The row stays so that the store's repeat of the same delivery is known. Later events of an erased order
      # are emptied when they arrive (Omni::Privacy::Guards).
      def store_events
        mine = Omni::StoreEvent.where(account_id: @account_id)
        found = mine.where(phone_hmac: @phone_hashes).or(mine.where(email_hmac: @email_hashes))
        loop do
          rows = found.limit(PART).to_a
          rows.group_by(&:store_connection_id).each do |store_id, part|
            refs = part.filter_map(&:order_ref)
            forget(mine.where(id: part.map(&:id)))
            forget(mine.where(store_connection_id: store_id, order_ref: refs)) if refs.any?
          end
          @pace.tick
          break if rows.size < PART
        end
      end

      def forget(events)
        events.where(status: %w[received waiting]).update_all(status: 'skipped')
        events.update_all(encrypted_payload: nil, phone_hmac: nil, email_hmac: nil, reason: 'erased', updated_at: Time.current)
      end
    end
  end
end
