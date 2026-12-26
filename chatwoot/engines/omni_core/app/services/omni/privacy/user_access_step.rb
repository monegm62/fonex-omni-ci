# frozen_string_literal: true

module Omni
  module Privacy
    # First the person loses access to the company, then the account's own row is emptied, in one transaction.
    # Under the workspace lock, as every change of members: two Admins cannot erase each other.
    class UserAccessStep
      # A token issued before the Keycloak account was deleted lives at most 15 minutes.
      BLOCK_FOR = 1.day
      EMPTY = {
        display_name: nil, message_signature: nil, custom_attributes: {}, ui_settings: {}, tokens: nil, unconfirmed_email: nil,
        reset_password_token: nil, confirmation_token: nil, current_sign_in_ip: nil, last_sign_in_ip: nil,
        current_sign_in_at: nil, last_sign_in_at: nil, otp_secret: nil, otp_backup_codes: nil, otp_required_for_login: false, type: nil
      }.freeze

      def self.address(user_id)
        "former-user-#{user_id}@erased.invalid"
      end

      def self.blocked_key(keycloak_id)
        "omni:privacy:erased_account:#{Digest::SHA256.hexdigest(keycloak_id.to_s)}"
      end

      def initialize(request)
        @request = request
        @account = request.account
      end

      def call
        subject = Omni::ErasedSubject.find_by(subject_type: 'user', subject_id: @request.subject_id) || remove_and_empty!
        @removal&.after_commit!
        keycloak_id = @request.subject_data['keycloak_id']
        ::Redis::Alfred.set(self.class.blocked_key(keycloak_id), '1', ex: BLOCK_FOR.to_i) if keycloak_id.present?
        ErasedList.write!(subject, @request)
      end

      private

      def remove_and_empty!
        ::ActiveRecord::Base.transaction do
          @account.lock!('FOR NO KEY UPDATE')
          user = ::User.lock.find_by(id: @request.subject_id)
          raise Refused, 'not_found' unless user

          UserRules.new(account: @account, user: user, actor: @request.requested_by, repeated: @request.options['repeated']).check!
          remember(user) if @request.subject_encrypted.blank?
          remove_membership!(user)
          empty!(user)
          Omni::ErasedSubject.create!(account_id: @account.id, subject_type: 'user', subject_id: user.id,
                                      privacy_request_id: @request.id, erased_at: Time.current)
        end
      end

      def remember(user)
        identity = Omni::OidcIdentity.find_by(user_id: user.id)
        @request.update!(subject_data: { 'names' => [user.name, user.display_name].compact_blank.uniq, 'email' => user.email,
                                         'keycloak_id' => identity&.subject })
      end

      def remove_membership!(user)
        membership = Omni::WorkspaceMembership.active.find_by(account_id: @account.id, user_id: user.id)
        return unless membership

        @removal = Omni::MemberRemoval.new(account: @account, membership: membership, actor: @request.requested_by || user).call
      end

      # update_all: Devise would send a mail about a changed address.
      def empty!(user)
        Omni::OidcIdentity.where(user_id: user.id).delete_all
        ::User.where(id: user.id).update_all(
          **EMPTY, name: Omni::Privacy.pseudonym('user', user.id, @account), email: self.class.address(user.id),
                   uid: self.class.address(user.id), encrypted_password: Devise::Encryptor.digest(::User, SecureRandom.hex(32)),
                   pubsub_token: ::User.generate_unique_secure_token, updated_at: Time.current
        )
      end
    end
  end
end
