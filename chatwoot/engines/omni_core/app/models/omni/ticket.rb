# frozen_string_literal: true

module Omni
  class Ticket < ApplicationRecord
    self.table_name = 'omni.tickets'

    TICKET_TYPES = %w[question problem task inquiry complaint request incident order_issue technical].freeze
    PRIORITIES = %w[low medium high urgent].freeze
    STATUSES = %w[open in_progress pending resolved closed].freeze
    ALLOWED_HTML_TAGS = %w[p br strong b em i u s ul ol li a code pre blockquote span img].freeze
    ALLOWED_HTML_ATTRS = %w[href target rel src alt].freeze
    SAFE_BLOB_IMG_SRC_REGEX = %r{\A/rails/active_storage/blobs/(?:redirect/|proxy/)?[A-Za-z0-9_\-=]+/(?!.*\.\.)[^/\s?#]+\z}

    belongs_to :account, class_name: '::Account'
    belongs_to :inbox, class_name: '::Inbox', optional: true
    belongs_to :workgroup, class_name: 'Omni::Workgroup', optional: true
    belongs_to :assignee, class_name: '::User', optional: true
    belongs_to :contact, class_name: '::Contact', optional: true
    belongs_to :conversation, class_name: '::Conversation', optional: true
    belongs_to :created_by_user, class_name: '::User', optional: true

    has_many :ticket_attachments, class_name: 'Omni::TicketAttachment', foreign_key: :ticket_id,
                                  dependent: :destroy, inverse_of: :ticket

    validates :subject, presence: true, length: { maximum: 200 }
    validates :ticket_type, presence: true, inclusion: { in: TICKET_TYPES }
    validates :priority, presence: true, inclusion: { in: PRIORITIES }
    validates :status, presence: true, inclusion: { in: STATUSES }
    validates :ticket_number, presence: true, uniqueness: { scope: :account_id }
    validate :associations_belong_to_account

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    before_validation :assign_ticket_number, on: :create
    before_validation :sanitize_fields

    def display_number
      "TKT-#{ticket_number}"
    end

    def category
      (custom_attributes || {})['category']
    end

    def tags
      Array((custom_attributes || {})['tags'])
    end

    private

    def assign_ticket_number
      return if ticket_number.present? || account_id.blank?

      self.ticket_number = Omni::TicketCounter.allocate_next!(account_id)
    end

    def sanitize_fields
      self.subject = subject.to_s.strip
      cleaned = ActionController::Base.helpers.sanitize(
        description_html.to_s,
        tags: ALLOWED_HTML_TAGS,
        attributes: ALLOWED_HTML_ATTRS
      ).to_s
      self.description_html = scrub_unsafe_images(cleaned)
    end

    # Only allows exact /rails/active_storage/blobs/... paths on <img>; rejects //host, absolute URLs, and data: (🟡 6).
    def scrub_unsafe_images(html)
      return html unless html.include?('<img')

      fragment = Nokogiri::HTML::DocumentFragment.parse(html)
      fragment.css('img').each do |img|
        if SAFE_BLOB_IMG_SRC_REGEX.match?(img['src'].to_s)
          img.attributes.each_key { |attr| img.remove_attribute(attr) unless %w[src alt].include?(attr) }
        else
          img.remove
        end
      end
      fragment.to_html
    end

    # Defense-in-depth cross-tenant guard (🔴 2) covering every write path.
    def associations_belong_to_account
      return if account_id.blank?

      validate_scoped_record(:inbox_id, ::Inbox)
      validate_scoped_record(:contact_id, ::Contact)
      validate_scoped_record(:conversation_id, ::Conversation)
      validate_scoped_record(:workgroup_id, Omni::Workgroup)
      validate_assignee_membership
    end

    def validate_scoped_record(attr, klass)
      val = public_send(attr)
      return if val.blank?
      return if klass.exists?(id: val, account_id: account_id)

      errors.add(attr, 'does not belong to this workspace')
    end

    def validate_assignee_membership
      return if assignee_id.blank?

      unless ::AccountUser.exists?(account_id: account_id, user_id: assignee_id)
        errors.add(:assignee_id, 'does not belong to this workspace')
        return
      end

      return if inbox_id.blank? || assignee_has_inbox_access?

      errors.add(:assignee_id, 'does not have access to the selected inbox')
    end

    def assignee_has_inbox_access?
      ::InboxMember.exists?(inbox_id: inbox_id, user_id: assignee_id) ||
        Omni::WorkspaceMembership.active.exists?(account_id: account_id, user_id: assignee_id, role: 'admin') ||
        ::AccountUser.exists?(account_id: account_id, user_id: assignee_id, role: :administrator)
    end
  end
end
