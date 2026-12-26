# frozen_string_literal: true

module Omni
  module Privacy
    # Everything the company holds about one contact, as named lists of plain rows. Colleagues are not named:
    # their names are their own personal data.
    class ContactContent
      REMOTE_CONVERSATIONS = 100
      CONTACT = %i[id name middle_name last_name email phone_number identifier location country_code contact_type blocked
                   additional_attributes custom_attributes last_activity_at created_at updated_at].freeze

      def initialize(account, contact, pace)
        @account = account
        @contact = contact
        @pace = pace
      end

      def lists
        own.merge(work).merge(ContactMarketing.new(@account, @contact, conversations).lists)
      end

      private

      def own
        {
          'contact' => [@contact.slice(*CONTACT).merge(tags: @contact.label_list.to_a)],
          'addresses' => addresses, 'merged_contacts' => merged,
          'notes' => @contact.notes.order(:id).map { |note| note.slice(:id, :content, :created_at) },
          'conversations' => conversations.includes(:inbox).find_each.lazy.map { |row| conversation_row(row) },
          'messages' => messages.lazy.map { |row| message_row(row) },
          'files' => files, 'comments' => comments
        }
      end

      def work
        {
          'tickets' => tickets, 'survey_answers' => surveys, 'orders' => orders, 'calls' => calls, 'ads' => ads,
          'ai_results' => insights + sentiments,
          'ai' => remote(Omni::AiServiceClient.new, 'omni-ai', Omni::AiServiceClient::Error),
          'automation' => remote(Omni::FlowsClient.new, 'omni-flows', Omni::FlowsClient::Error)
        }
      end

      def conversations
        ::Conversation.where(account_id: @account.id, contact_id: @contact.id)
      end

      # The rows of a table that belong to the contact, or to one of its conversations.
      def mine(model)
        all = model.where(account_id: @account.id)
        all.where(contact_id: @contact.id).or(all.where(conversation_id: conversations.select(:id))).order(:id)
      end

      def of_conversations(model)
        model.where(account_id: @account.id, conversation_id: conversations.select(:id)).order(:id)
      end

      def addresses
        @contact.contact_inboxes.includes(:inbox).map do |link|
          { channel: link.inbox&.name, channel_type: link.inbox&.channel_type.to_s.demodulize, address: link.source_id,
            created_at: link.created_at }
        end
      end

      def merged
        Omni::ContactMerge.where(surviving_contact_id: @contact.id).order(:id).map do |merge|
          { merged_at: merge.created_at, removed_contact: merge.snapshot['contact'], contact_before: merge.snapshot['survivor_before'] }
        end
      end

      def conversation_row(row)
        row.slice(:id, :display_id, :status, :created_at, :last_activity_at, :additional_attributes, :custom_attributes)
           .merge(channel: row.inbox&.name, labels: row.cached_label_list_array)
      end

      def messages
        Enumerator.new do |out|
          conversations.order(:id).pluck(:id).each do |id|
            scope = ::Message.unscoped.where(conversation_id: id, account_id: @account.id).where.not(message_type: :activity)
            Walk.messages(scope).each { |message| out << message }
          end
        end
      end

      def message_row(row)
        { id: row.id, conversation_id: row.conversation_id, created_at: row.created_at, from: sender(row), internal: row.private?,
          text: Omni::MentionNotice.plain(row.content), status: row.status, email: row.content_attributes&.dig('email').presence }
      end

      def sender(row)
        return 'customer' if row.incoming?

        row.sender_type == 'User' ? 'company' : 'automatic'
      end

      def files
        in_conversations = ::Message.unscoped.where(conversation_id: conversations.select(:id)).select(:id)
        ::Attachment.where(message_id: in_conversations).includes(file_attachment: :blob).find_each.lazy.map do |file|
          blob = file.file.blob
          { message_id: file.message_id, kind: file.file_type, name: blob&.filename.to_s, type: blob&.content_type, bytes: blob&.byte_size,
            address: file.external_url, latitude: file.coordinates_lat, longitude: file.coordinates_long,
            transcript: file.meta&.dig('transcribed_text'), created_at: file.created_at }
        end
      end

      def comments
        of_conversations(Omni::SocialComment).map do |row|
          row.slice(:id, :platform, :post_id, :commenter_name, :commenter_id, :body, :permalink_url, :created_at)
        end
      end

      def tickets
        mine(Omni::Ticket).includes(:ticket_attachments).map do |row|
          row.slice(:display_number, :subject, :description_html, :ticket_type, :status, :priority, :custom_attributes, :created_at)
             .merge(files: row.ticket_attachments.map(&:filename))
        end
      end

      def surveys
        ::CsatSurveyResponse.where(account_id: @account.id, contact_id: @contact.id).order(:id).map do |row|
          row.slice(:conversation_id, :rating, :feedback_message, :created_at)
        end
      end

      def orders
        mine(Omni::SalesOrder).map do |row|
          row.slice(:external_order_id, :source_platform, :status, :currency, :metadata, :ordered_at)
             .merge(amount: row.amount_cents / 100.0)
        end
      end

      def calls
        mine(Omni::ContactMerger::Call).map { |row| row.slice(:conversation_id, :status, :started_at, :duration_seconds, :transcript) }
      end

      def ads
        of_conversations(Omni::AdReferral).map do |row|
          row.slice(:conversation_id, :platform, :source_id, :headline, :source_url, :click_id, :received_at)
        end
      end

      # What the AI concluded about the customer.
      def insights
        of_conversations(Omni::ConversationInsight).map do |row|
          { conversation_id: row.conversation_id, kind: 'sale', result: row.classification, reason: row.root_cause, score: row.lead_score,
            quote: row.evidence, at: row.extracted_at }
        end
      end

      def sentiments
        of_conversations(Omni::ConversationSentiment).map do |row|
          { conversation_id: row.conversation_id, kind: 'sentiment', result: row.human_sentiment || row.ai_sentiment, reason: nil,
            score: nil, quote: nil, at: row.updated_at }
        end
      end

      # The two services answer page by page, in one shape: kind, conversation, time and content.
      def remote(client, service, error)
        Enumerator.new do |out|
          conversations.order(:id).pluck(:id).each_slice(REMOTE_CONVERSATIONS) do |ids|
            after = nil
            loop do
              page = client.export(account_id: @account.id, conversation_ids: ids, after: after)
              page['items'].each { |item| out << item.slice('kind', 'conversation_id', 'at', 'data') }
              @pace.tick
              break unless (after = page['next'])
            end
          end
        rescue error
          raise Unfinished.new(service, 'unreachable')
        end
      end
    end
  end
end
