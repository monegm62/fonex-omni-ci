# frozen_string_literal: true

module Omni
  # Some of a company's messages that are older than its time, oldest first, and which of them may go. Skipped:
  # - messages of a conversation that is not resolved
  # - a contact under a legal hold, and everybody with an open or failed privacy request: these always win
  class MessageCleanupPage
    SIZE = 500
    # Files are deleted one by one, so a page with many of them is cut.
    FILES = 50
    COLUMNS = %i[id created_at conversation_id sender_type sender_id].freeze
    Row = Struct.new(*COLUMNS)

    attr_reader :rows

    def initialize(account_id, cutoff, after)
      @account_id = account_id
      old = ::Message.unscoped.where(account_id: account_id, created_at: ...cutoff)
      old = old.where('created_at >= ? AND (created_at, id) > (?, ?)', after.first, *after) if after
      @rows = old.order(:created_at, :id).limit(SIZE).pluck(*COLUMNS).map { |values| Row.new(*values) }
      @rows = @rows.first(allowed_by_files)
    end

    def last
      [rows.last.created_at, rows.last.id] if rows.any?
    end

    # Asked again before the messages go, once no hold can be placed any more.
    def ids
      open = conversations.where.not(status: :resolved).ids.to_set
      held = conversations.where(contact_id: blocked('contact')).ids.to_set
      contacts = blocked('contact').to_set
      users = blocked('user').to_set
      rows.reject do |row|
        open.include?(row.conversation_id) || held.include?(row.conversation_id) ||
          (row.sender_type == 'Contact' && contacts.include?(row.sender_id)) ||
          (row.sender_type == 'User' && users.include?(row.sender_id))
      end.map(&:id)
    end

    # Placing a hold locks the contact too and so waits; a customer who writes does not wait.
    def lock_contacts!
      ids = conversations.distinct.pluck(:contact_id) | rows.select { |row| row.sender_type == 'Contact' }.map(&:sender_id)
      ::Contact.where(id: ids).order(:id).lock('FOR KEY SHARE').pluck(:id)
    end

    # The conversations that have no message left once these are gone.
    def emptied_by(ids)
      left = ::Message.unscoped.where('messages.conversation_id = conversations.id').where.not(id: ids)
      conversations.where(id: conversation_ids_of(ids)).where.not(left.arel.exists).ids
    end

    def conversation_ids_of(ids)
      chosen = ids.to_set
      rows.select { |row| chosen.include?(row.id) }.map(&:conversation_id).uniq
    end

    private

    def conversations
      ::Conversation.where(account_id: @account_id, id: rows.map(&:conversation_id).uniq)
    end

    def blocked(type)
      requests = Omni::PrivacyRequest.where(account_id: @account_id, subject_type: type, status: [*Omni::PrivacyRequest::OPEN, 'failed'])
      holds = type == 'contact' ? Omni::PrivacyHold.where(account_id: @account_id).pluck(:contact_id) : []
      requests.pluck(:subject_id) | holds
    end

    def allowed_by_files
      files = ::Attachment.where(message_id: rows.map(&:id)).group(:message_id).count
      seen = 0
      # At least one, or a message with very many files would stay for ever.
      [rows.take_while { |row| (seen += files.fetch(row.id, 0)) <= FILES }.size, 1].max
    end
  end
end
