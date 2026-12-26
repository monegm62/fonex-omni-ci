# frozen_string_literal: true

module Omni
  module Privacy
    # Takes the orders of an Admin: export, erase, try again, and the legal hold of a contact.
    class Requests
      def initialize(account:, actor:, http_request: nil)
        @account = account
        @actor = actor
        @http_request = http_request
      end

      def create!(subject, kind:, keep_text: false, confirm_name: nil)
        raise Refused, 'name_mismatch' if kind == 'erase' && !subject.named?(confirm_name)

        request = save!(subject, kind, kind == 'erase' ? { 'keep_text' => keep_text == true } : {})
        PrivacyRequestJob.perform_later(request.id)
        request
      rescue Refused => e
        # Outside the transaction that was given up, or the row would go with it.
        refused!(subject, kind, e.code) unless e.code == 'name_mismatch'
        raise
      end

      # After a backup was restored (rake omni:privacy:repeat_erases).
      def repeat!(subject, keep_text:)
        request = save!(subject, 'erase', { 'keep_text' => keep_text == true, 'repeated' => true })
        PrivacyRequestJob.perform_later(request.id)
        request
      end

      def try_again!(request)
        started = PrivacyRequest.where(id: request.id, status: 'failed').update_all(
          status: 'pending', attempts: 0, failures: {}, next_attempt_at: Time.current, updated_at: Time.current
        )
        raise Refused, 'not_failed' if started.zero?

        request.reload.audit!('retried', actor: @actor, http_request: @http_request, kind: request.kind)
        PrivacyRequestJob.perform_later(request.id)
        request
      rescue ActiveRecord::RecordNotUnique
        # Meanwhile somebody made a new one.
        raise Refused, 'already_open'
      end

      def hold!(contact)
        ::ActiveRecord::Base.transaction do
          contact.lock!
          raise Refused, 'already_erased' if Omni::ErasedSubject.erased?('contact', contact.id)
          raise Refused, 'erase_running' if erase_started?(contact)
          next if Omni::PrivacyHold.exists?(contact_id: contact.id)

          Omni::PrivacyHold.create!(account_id: @account.id, contact_id: contact.id, placed_by_user_id: @actor.id)
          audit_hold!('hold_placed', contact)
        end
      end

      def release!(contact)
        ::ActiveRecord::Base.transaction do
          released = Omni::PrivacyHold.where(account_id: @account.id, contact_id: contact.id).delete_all
          audit_hold!('hold_released', contact) if released.positive?
        end
      end

      private

      # One order at a time per company, so that an export and an erase of one person never pass each other.
      def save!(subject, kind, options)
        ::ActiveRecord::Base.transaction do
          @account.lock!('FOR NO KEY UPDATE')
          check!(subject, kind, repeated: options['repeated'])
          request = PrivacyRequest.create!(account_id: @account.id, subject_type: subject.type, subject_id: subject.id, kind: kind,
                                           options: options, requested_by_user_id: @actor&.id, next_attempt_at: Time.current)
          request.audit!("#{kind}_requested", actor: @actor, http_request: @http_request, **options.symbolize_keys)
          request
        end
      rescue ActiveRecord::RecordNotUnique
        raise Refused, 'already_open'
      end

      def check!(subject, kind, repeated:)
        raise Refused, 'already_erased' if subject.erased?

        open = PrivacyRequest.open.of_subject(subject.type, subject.id).for_account(@account.id)
        raise Refused, 'already_open' if open.exists?(kind: kind)
        raise Refused, "#{kind == 'erase' ? 'export' : 'erase'}_running" if open.exists?
        return if kind == 'export'
        raise Refused, 'legal_hold' if subject.held?

        UserRules.new(account: @account, user: subject.record, actor: @actor, repeated: repeated).check! unless subject.contact?
      end

      # An erase that has not started yet finds the hold and stops. One that has started cannot be undone.
      def erase_started?(contact)
        PrivacyRequest.of_subject('contact', contact.id).exists?(kind: 'erase', status: 'running')
      end

      def refused!(subject, kind, code)
        PrivacyRequest.new(account_id: @account.id, subject_type: subject.type, subject_id: subject.id)
                      .audit!('refused', actor: @actor, http_request: @http_request, kind: kind, reason: code)
      end

      def audit_hold!(action, contact)
        Omni::AuditLog.record!(action: "privacy.#{action}", actor_user_id: @actor.id, account_id: @account.id,
                               target_type: 'Contact', target_id: contact.id, request: @http_request)
      end
    end
  end
end
