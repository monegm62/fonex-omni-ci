# frozen_string_literal: true

module Omni
  module Privacy
    # Erases one staff user. The row stays under a pseudonym, so messages, reports and the audit log still
    # point at one former person.
    class UserEraser
      STEPS = %w[access keycloak records texts omni-ai].freeze

      def initialize(request, pace:, final:)
        @request = request
        @account = request.account
        @user_id = request.subject_id
        @pace = pace
        @final = final
      end

      def run(step)
        case step
        when 'access' then UserAccessStep.new(@request).call
        when 'keycloak' then delete_account
        when 'records' then records
        when 'texts' then UserTexts.new(@request, @pace).call
        when 'omni-ai' then forget_evaluations
        end
      end

      private

      def delete_account
        subject = @request.subject_data['keycloak_id']
        return if subject.blank?
        raise Unfinished.new('keycloak', 'not_set_up') if Omni::KeycloakAdminClient.missing_settings.any?

        Omni::KeycloakAdminClient.new.delete_account!(subject)
      rescue Omni::KeycloakAdminClient::Error
        raise Unfinished.new('keycloak', 'unreachable')
      end

      def records
        invitations
        # Push addresses, sign-ins with IP addresses, own filters, and macros nobody else can see.
        [::NotificationSubscription, ::UserSession, ::CustomFilter].each { |model| model.where(user_id: @user_id).delete_all }
        ::AccessToken.where(owner_type: 'User', owner_id: @user_id).delete_all
        ::Notification.where(user_id: @user_id).in_batches(of: 1_000) { |part| part.delete_all && @pace.tick }
        Omni::Macro.where(created_by_id: @user_id, shared: false).delete_all
        Omni::TicketSavedFilter.where(created_by_user_id: @user_id, is_shared: false).delete_all
        Files.delete!('User', [@user_id])
        @pace.tick
      end

      # An invitation another company sent to the same address, and nobody accepted, is that company's.
      def invitations
        email = @request.subject_data['email']
        all = Omni::Invitation.where(accepted_user_id: @user_id).or(Omni::Invitation.where(claimed_user_id: @user_id))
        rows = all.or(Omni::Invitation.where(account_id: @account.id, email: email))
        rows.pending.update_all(state: 'rejected')
        rows.update_all(email: UserAccessStep.address(@user_id), full_name: Omni::Privacy.pseudonym('user', @user_id, @account),
                        keycloak_user_id: nil)
      end

      def forget_evaluations
        client = Omni::AiServiceClient.new
        @pace.tick until client.purge(account_id: @account.id, user_id: @user_id)
      rescue Omni::AiServiceClient::Error
        raise Unfinished.new('omni-ai', 'unreachable')
      end
    end
  end
end
