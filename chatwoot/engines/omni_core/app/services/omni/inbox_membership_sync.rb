# frozen_string_literal: true

module Omni
  # Ensures workgroup members have Chatwoot InboxMember access to routed inboxes while
  # tracking only Omni-created memberships so manually assigned admin memberships are preserved.
  class InboxMembershipSync
    def initialize(account:)
      @account = account
    end

    def sync!
      desired = desired_inbox_user_pairs
      grant_missing!(desired)
      revoke_stale_managed!(desired)
    end

    def ensure_member!(inbox_id:, user_id:)
      return if inbox_id.blank? || user_id.blank?
      return if ::InboxMember.exists?(inbox_id: inbox_id, user_id: user_id)

      ::InboxMember.create!(inbox_id: inbox_id, user_id: user_id)
      Omni::ManagedInboxMember.find_or_create_by!(account_id: @account.id, inbox_id: inbox_id, user_id: user_id)
    end

    private

    def desired_inbox_user_pairs
      rule_rows = Omni::RoutingRule.for_account(@account.id).where(enabled: true).pluck(:workgroup_id, :inbox_id)
      return Set.new if rule_rows.empty?

      inboxes_by_wg = Hash.new { |h, k| h[k] = [] }
      rule_rows.each { |wg_id, inbox_id| inboxes_by_wg[wg_id] << inbox_id }

      member_rows = Omni::WorkgroupMember.where(workgroup_id: inboxes_by_wg.keys).pluck(:workgroup_id, :user_id)
      pairs = Set.new
      member_rows.each do |wg_id, user_id|
        inboxes_by_wg[wg_id].each { |inbox_id| pairs.add([inbox_id, user_id]) }
      end
      pairs
    end

    def grant_missing!(desired)
      return if desired.empty?

      inbox_ids = desired.map(&:first).uniq
      existing = ::InboxMember.where(inbox_id: inbox_ids).pluck(:inbox_id, :user_id).to_set

      desired.each do |inbox_id, user_id|
        next if existing.include?([inbox_id, user_id])

        ::InboxMember.create!(inbox_id: inbox_id, user_id: user_id)
        Omni::ManagedInboxMember.find_or_create_by!(account_id: @account.id, inbox_id: inbox_id, user_id: user_id)
      end
    end

    def revoke_stale_managed!(desired)
      Omni::ManagedInboxMember.for_account(@account.id).find_each do |managed|
        next if desired.include?([managed.inbox_id, managed.user_id])

        ::InboxMember.where(inbox_id: managed.inbox_id, user_id: managed.user_id).destroy_all
        managed.destroy!
      end
    end
  end
end
