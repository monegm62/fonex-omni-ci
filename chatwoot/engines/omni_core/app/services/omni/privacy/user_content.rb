# frozen_string_literal: true

module Omni
  module Privacy
    # What one company holds about a staff user, as named lists of plain rows. Never what another company the
    # same person works in holds.
    class UserContent
      MEMBERSHIP_ACTIONS = %w[member.invited member.role_changed member.removed member.capacity_updated].freeze

      def initialize(account, user, pace)
        @account = account
        @user = user
        @pace = pace
      end

      def lists
        {
          'profile' => [profile], 'membership' => memberships, 'role_history' => role_history, 'workgroups' => workgroups,
          'shifts' => shifts, 'state_log' => state_log, 'messages' => messages, 'tickets' => tickets, 'invitations' => invitations,
          'evaluations' => evaluations
        }
      end

      private

      def profile
        identity = Omni::OidcIdentity.find_by(user_id: @user.id)
        { id: @user.id, name: @user.name, display_name: @user.display_name, email: @user.email, language: identity&.preferred_locale,
          signature: @user.message_signature, custom_attributes: @user.custom_attributes, last_sign_in_at: identity&.last_login_at,
          created_at: @user.created_at }
      end

      def memberships
        Omni::WorkspaceMembership.where(account_id: @account.id, user_id: @user.id).map do |row|
          { company: @account.name, role: row.role, capacity: row.capacity, joined_at: row.created_at, removed_at: row.removed_at }
        end
      end

      def role_history
        ids = Omni::WorkspaceMembership.where(account_id: @account.id, user_id: @user.id).pluck(:id).map(&:to_s)
        Omni::AuditLog.where(account_id: @account.id, action: MEMBERSHIP_ACTIONS, target_type: 'Omni::WorkspaceMembership', target_id: ids)
                      .order(:id).map { |row| { action: row.action, details: row.metadata, at: row.created_at } }
      end

      def workgroups
        rows = Omni::WorkgroupMember.joins(:workgroup).where(user_id: @user.id, Omni::Workgroup.table_name => { account_id: @account.id })
        rows.includes(:workgroup).map { |row| { workgroup: row.workgroup.name, skills: row.skills, since: row.created_at } }
      end

      def shifts
        Omni::ShiftSchedule.where(account_id: @account.id, user_id: @user.id).includes(:shift).order(:id).map do |row|
          { shift: row.shift&.name, from: row.effective_from, to: row.effective_to }
        end
      end

      def state_log
        Omni::AgentStateLog.where(account_id: @account.id, user_id: @user.id).find_each.lazy.map do |row|
          { state: row.state, reason: row.reason_name_snapshot, from: row.started_at, to: row.ended_at, seconds: row.duration_sec }
        end
      end

      def messages
        scope = ::Message.unscoped.where(sender_type: 'User', sender_id: @user.id, account_id: @account.id)
        Walk.messages(scope).lazy.map do |row|
          { id: row.id, conversation_id: row.conversation_id, created_at: row.created_at, internal: row.private?,
            text: Omni::MentionNotice.plain(row.content) }
        end
      end

      def tickets
        Omni::Ticket.for_account(@account.id).where(assignee_id: @user.id).find_each.lazy.map do |row|
          row.slice(:display_number, :subject, :ticket_type, :status, :priority, :created_at)
        end
      end

      def invitations
        all = Omni::Invitation.where(account_id: @account.id)
        mine = all.where(accepted_user_id: @user.id).or(all.where(claimed_user_id: @user.id)).or(all.where(email: @user.email))
        mine.order(:id).map { |row| row.slice(:email, :full_name, :role, :status, :created_at) }
      end

      # How the AI and the supervisors rated their conversations (omni-ai).
      def evaluations
        Enumerator.new do |out|
          after = nil
          loop do
            page = Omni::AiServiceClient.new.export(account_id: @account.id, user_id: @user.id, after: after)
            page['items'].each { |item| out << item.slice('kind', 'conversation_id', 'at', 'data') }
            @pace.tick
            break unless (after = page['next'])
          end
        rescue Omni::AiServiceClient::Error
          raise Unfinished.new('omni-ai', 'unreachable')
        end
      end
    end
  end
end
