# frozen_string_literal: true

module Omni
  module Privacy
    # Who may not be erased. Asked when the order is given, and again under the workspace lock before anything
    # is changed.
    class UserRules
      # `repeated`: the erase of a restored backup, which was allowed when it was first done.
      def initialize(account:, user:, actor:, repeated: false)
        @account = account
        @user = user
        @actor = actor
        @above_companies = repeated || Omni::Installation.owner?(actor)
      end

      def check!
        raise Refused, 'installation_owner' if Omni::Installation.owner?(@user)
        raise Refused, 'cannot_erase_self' if @actor && @actor.id == @user.id

        membership = Omni::WorkspaceMembership.active.find_by(account_id: @account.id, user_id: @user.id)
        raise Refused, 'last_admin' if membership && Omni::WorkspaceMembership.last_admin?(membership)
        raise Refused, 'other_workspace' if elsewhere?
      end

      private

      # One account can serve several companies. One of them may not erase it for the others: only the
      # installation owner can, when the person works in none of them any more.
      def elsewhere?
        others = Omni::WorkspaceMembership.where(user_id: @user.id).where.not(account_id: @account.id)
        return true if others.active.exists? || ::AccountUser.where(user_id: @user.id).where.not(account_id: @account.id).exists?

        !@above_companies && others.exists?
      end
    end
  end
end
