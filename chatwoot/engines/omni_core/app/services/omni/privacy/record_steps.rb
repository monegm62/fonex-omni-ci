# frozen_string_literal: true

module Omni
  module Privacy
    # Tickets, and the smaller records that hang on a contact or its conversations.
    class RecordSteps
      PART = 200
      # What the sales report and the stores read of an order.
      ORDER_KEYS = %w[store_connection_id type root_cause lead_score].freeze
      TICKET_KEYS = %w[category tags].freeze

      def initialize(erased, pace)
        @erased = erased
        @account_id = erased.account.id
        @pace = pace
      end

      # Each list goes on after its last row, so that a contact with very many is not read from the start again.
      def tickets
        all = Omni::Ticket.for_account(@account_id)
        parts(all.where(contact_id: @erased.contact_id).or(all.where(conversation_id: conversation_ids)), 'tickets') do |rows|
          files = Omni::TicketAttachment.where(account_id: @account_id, ticket_id: rows.map(&:id))
          Files.delete!('Omni::TicketAttachment', files.ids)
          files.delete_all
          rows.each { |ticket| empty_ticket(ticket) }
        end
      end

      def call
        ::Note.where(account_id: @account_id, contact_id: @erased.contact_id).delete_all
        @pace.each_walk(%w[surveys orders calls conversation_records]) { |walk, _place| send(walk) }
        old_campaigns
        imports
        @pace.tick
      end

      private

      def parts(rows, walk)
        place = @pace.cursor.to_s.delete_prefix("#{walk}:").to_i if @pace.cursor.to_s.start_with?("#{walk}:")
        rows.where('id > ?', place.to_i).find_in_batches(batch_size: PART) do |part|
          yield part
          @pace.tick("#{walk}:#{part.last.id}")
        end
      end

      def conversation_ids = @erased.conversations.select(:id)

      def empty_ticket(ticket)
        ticket.update_columns(
          subject: @erased.text(ticket.subject, instead: @erased.pseudonym).truncate(200),
          description_html: @erased.text(ticket.description_html, instead: ''),
          custom_attributes: ticket.custom_attributes.to_h.slice(*TICKET_KEYS)
        )
      end

      # The rating stays for the report; the words go.
      def surveys
        parts(::CsatSurveyResponse.where(account_id: @account_id, contact_id: @erased.contact_id), 'surveys') do |rows|
          rows.each do |answer|
            answer.update_columns(feedback_message: @erased.text(answer.feedback_message),
                                  csat_review_notes: @erased.text(answer.csat_review_notes))
          end
        end
      end

      def orders
        all = Omni::SalesOrder.where(account_id: @account_id)
        parts(all.where(contact_id: @erased.contact_id).or(all.where(conversation_id: conversation_ids)), 'orders') do |rows|
          rows.each { |order| order.update_columns(metadata: order.metadata.to_h.slice(*ORDER_KEYS).merge('erased' => true)) }
        end
      end

      def calls
        parts(Omni::ContactMerger::Call.where(account_id: @account_id, contact_id: @erased.contact_id), 'calls') do |rows|
          Files.delete!('Call', rows.map(&:id))
          rows.each do |call|
            call.update_columns(transcript: nil, meta: {}, ring_state: {}, provider_call_id: ErasedSource.key(call.provider_call_id))
          end
        end
      end

      def conversation_records
        parts(@erased.conversations.select(:id), 'conversation_records') do |part|
          ids = part.map(&:id)
          # The customer's own sentence, the AI's reason in words, a colleague's transfer note.
          Omni::ConversationInsight.where(account_id: @account_id, conversation_id: ids).update_all(evidence: nil)
          events = Omni::ConversationEvent.where(account_id: @account_id, conversation_id: ids)
          events.where("metadata ->> 'note' IS NOT NULL").update_all("metadata = metadata - 'note'")
          events.where(event_type: 'bot_handover').where("metadata ->> 'reason' IS NOT NULL").update_all("metadata = metadata - 'reason'")
          Omni::AdReferral.where(account_id: @account_id, conversation_id: ids).update_all(click_id: nil)
        end
      end

      # Chatwoot's own campaigns: switched off here, but rows may exist.
      def old_campaigns
        Omni::ContactMerger::LegacyCampaignRecipient.where(account_id: @account_id, contact_id: @erased.contact_id)
                                                    .update_all(source_id: nil, message_content: nil, error_message: nil)
      end

      # The uploaded lists that brought this contact in are deleted now, not after their 30 days.
      def imports
        items = ::DataImportItem.where(chatwoot_record_type: 'Contact', chatwoot_record_id: @erased.contact_id)
        ::DataImport.where(account_id: @account_id, id: items.select(:data_import_id)).find_each do |import|
          next if import.source_metadata['artifacts_expired_at'].present?

          import.update_columns(source_metadata: import.source_metadata.merge('artifacts_cleanup_pending' => true))
          ::Internal::ExpireDataOperationFilesJob.perform_later
        end
        items.update_all(metadata: {}, last_error_message: nil)
        ::DataImportMapping.where(account_id: @account_id, chatwoot_record_type: 'Contact', chatwoot_record_id: @erased.contact_id)
                           .delete_all
      end
    end
  end
end
