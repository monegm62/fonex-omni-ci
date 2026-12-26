# frozen_string_literal: true

module Omni
  # One order of an Admin to export or erase one person's data. The work is Omni::Privacy::Runner.
  class PrivacyRequest < ApplicationRecord
    self.table_name = 'omni.privacy_requests'

    KINDS = %w[export erase].freeze
    SUBJECT_TYPES = %w[contact user].freeze
    # waiting: a service did not answer, it is tried again by itself. failed: a person must press Try again.
    OPEN = %w[pending running waiting].freeze
    STATUSES = [*OPEN, 'failed', 'completed'].freeze
    KEEP_FILE = 7.days

    belongs_to :account, class_name: '::Account'
    belongs_to :requested_by, class_name: '::User', foreign_key: :requested_by_user_id, optional: true, inverse_of: false
    # Encrypted (Omni::Privacy::SealedFile).
    has_one_attached :file

    validates :kind, inclusion: { in: KINDS }
    validates :subject_type, inclusion: { in: SUBJECT_TYPES }
    validates :status, inclusion: { in: STATUSES }

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :open, -> { where(status: OPEN) }
    scope :of_subject, ->(type, id) { where(subject_type: type, subject_id: id) }
    # What the sweep starts: due, and nobody is working on it.
    scope :due, lambda {
      open.where('next_attempt_at IS NULL OR next_attempt_at <= ?', Time.current)
          .where('lease_until IS NULL OR lease_until < ?', Time.current)
    }

    KINDS.each { |name| define_method(:"#{name}?") { kind == name } }

    def self.open_for?(type, ids, kind: KINDS)
      open.exists?(subject_type: type, subject_id: ids, kind: kind)
    end

    def keep_text?
      options['keep_text'] == true
    end

    # What the steps need to know of the person, until the last one is done.
    def subject_data
      subject_encrypted.present? ? Omni::SecretBox.decrypt_json(subject_encrypted) : {}
    end

    def subject_data=(value)
      self.subject_encrypted = value.presence && Omni::SecretBox.encrypt_json(value)
    end

    def file_ready?
      export? && status == 'completed' && file_key_encrypted.present? && expires_at&.future?
    end

    # Without its key a copy of the file in a backup cannot be read either.
    def delete_file!
      Omni::Privacy::Files.delete!('Omni::PrivacyRequest', [id])
      update!(file_key_encrypted: nil)
      audit!('file_deleted')
    end

    def audit!(action, actor: nil, http_request: nil, **metadata)
      Omni::AuditLog.record!(
        action: "privacy.#{action}", actor_user_id: actor&.id, account_id: account_id,
        target_type: subject_type == 'contact' ? 'Contact' : 'User', target_id: subject_id,
        metadata: { request_id: id }.merge(metadata), request: http_request
      )
    end
  end
end
