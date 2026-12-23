# frozen_string_literal: true

module Omni
  class WorkgroupManager
    class ManageError < StandardError; end

    # Deleting a workgroup cascades to its queue entries; a waiting
    # conversation would lose its entry and never be routed again.
    class QueuedConversationsError < ManageError
      attr_reader :queued_count

      def initialize(queued_count)
        @queued_count = queued_count
        super("#{queued_count} conversation(s) are waiting in this workgroup's queue")
      end
    end

    def initialize(account:)
      @account = account
    end

    def create!(attrs:, actor: nil)
      ActiveRecord::Base.transaction do
        team = create_chatwoot_team!(attrs[:name].to_s.strip, attrs[:description])
        workgroup = Omni::Workgroup.new(account: @account, chatwoot_team: team)
        apply_workgroup_attributes!(workgroup, attrs)
        workgroup.save!
        sync_members!(workgroup, attrs)
        sync_channel_routing_rules!(workgroup, attrs)
        sync_inbox_memberships!
        log_audit('workgroup.created', workgroup.id, { name: workgroup.name, priority: workgroup.priority }, actor)
        Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'workgroup.created', workgroup_ids: [workgroup.id])
        workgroup.reload
      end
    end

    def update!(workgroup:, attrs:, actor: nil)
      ActiveRecord::Base.transaction do
        apply_workgroup_attributes!(workgroup, attrs)
        workgroup.save!
        sync_chatwoot_team!(workgroup)
        sync_members!(workgroup, attrs) if attrs.key?(:members) || attrs.key?(:member_ids)
        sync_channel_routing_rules!(workgroup, attrs) if attrs.key?(:inbox_ids)
        sync_inbox_memberships!
        log_audit('workgroup.updated', workgroup.id, { name: workgroup.name, priority: workgroup.priority }, actor)
        Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'workgroup.updated', workgroup_ids: [workgroup.id])
        workgroup.reload
      end
    end

    def destroy!(workgroup:, actor: nil)
      ActiveRecord::Base.transaction do
        # The row lock makes a concurrent enqueue (its FK check) wait for us.
        workgroup.lock!
        queued_count = workgroup.queue_entries.where(status: 'queued').count
        raise QueuedConversationsError, queued_count if queued_count.positive?

        team = workgroup.chatwoot_team
        snapshot = { id: workgroup.id, name: workgroup.name }
        workgroup.destroy!
        team&.destroy!
        sync_inbox_memberships!
        log_audit('workgroup.deleted', snapshot[:id], snapshot, actor)
        Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'workgroup.deleted', workgroup_ids: [snapshot[:id]])
      end
    end

    private

    def apply_workgroup_attributes!(workgroup, attrs)
      workgroup.name = attrs[:name].to_s.strip if attrs.key?(:name)
      workgroup.description = attrs[:description] if attrs.key?(:description)
      workgroup.priority = attrs[:priority].to_i if attrs.key?(:priority)
      workgroup.allow_agent_readiness = cast_bool(attrs[:allow_agent_readiness]) if attrs.key?(:allow_agent_readiness)
      workgroup.routing_strategy = attrs[:routing_strategy].to_s if attrs.key?(:routing_strategy)
      workgroup.max_concurrent_conversations = attrs[:max_concurrent_conversations].to_i if attrs.key?(:max_concurrent_conversations)
      workgroup.handover_timeout_sec = attrs[:handover_timeout_sec].to_i if attrs.key?(:handover_timeout_sec)
    end

    def create_chatwoot_team!(name, description)
      ::Team.create!(account: @account, name: unique_team_name(name), description: description.to_s, allow_auto_assign: false)
    end

    def sync_chatwoot_team!(workgroup)
      team = workgroup.chatwoot_team
      return unless team

      team.update!(name: unique_team_name(workgroup.name, exclude_team_id: team.id), description: workgroup.description.to_s,
                   allow_auto_assign: false)
    end

    def unique_team_name(raw_name, exclude_team_id: nil)
      base = raw_name.to_s.gsub(/[[:cntrl:]]/, '').strip.downcase
      base = "workgroup-#{SecureRandom.hex(3)}" if base.blank?
      scope = ::Team.where(account_id: @account.id)
      scope = scope.where.not(id: exclude_team_id) if exclude_team_id
      return base unless scope.exists?(name: base)

      "#{base}-#{SecureRandom.hex(2)}"
    end

    def sync_members!(workgroup, attrs)
      member_specs = normalize_member_specs(attrs)
      return if member_specs.nil?

      valid_user_ids = allowed_workspace_user_ids(member_specs.map { |m| m[:user_id] })
      keep_ids = []
      member_specs.each do |spec|
        next unless valid_user_ids.include?(spec[:user_id])

        keep_ids << spec[:user_id]
        upsert_member!(workgroup, spec)
      end

      workgroup.workgroup_members.where.not(user_id: keep_ids).destroy_all
      sync_chatwoot_team_members!(workgroup.chatwoot_team, keep_ids)
    end

    def upsert_member!(workgroup, spec)
      member = workgroup.workgroup_members.find_or_initialize_by(user_id: spec[:user_id])
      member.skills = spec[:skills] if spec.key?(:skills)
      member.max_concurrent_conversations = spec[:max_concurrent_conversations] if spec.key?(:max_concurrent_conversations)
      member.agent_ready = cast_bool(spec[:agent_ready], default: true) if spec.key?(:agent_ready)
      member.routable = !collaborator_user?(spec[:user_id])
      member.save!
    end

    def normalize_member_specs(attrs)
      return parse_member_hashes(attrs[:members]) if attrs[:members].is_a?(Array)
      return attrs[:member_ids].map(&:to_i).select(&:positive?).uniq.map { |uid| { user_id: uid } } if attrs[:member_ids].is_a?(Array)

      nil
    end

    def parse_member_hashes(list)
      list.filter_map do |entry|
        next unless entry.is_a?(Hash)

        row = entry.with_indifferent_access
        uid = row[:user_id].to_i
        next if uid <= 0

        spec = { user_id: uid }
        cap_key = :max_concurrent_conversations
        spec[:skills] = Array(row[:skills]) if row.key?(:skills)
        spec[cap_key] = row[cap_key].presence&.to_i if row.key?(cap_key)
        spec[:agent_ready] = row[:agent_ready] if row.key?(:agent_ready)
        spec
      end
    end

    def collaborator_user?(user_id)
      Omni::WorkspaceMembership.active.exists?(account_id: @account.id, user_id: user_id, role: 'collaborator')
    end

    def allowed_workspace_user_ids(candidate_ids)
      ids = candidate_ids.uniq
      return [] if ids.empty?

      ws_ids = Omni::WorkspaceMembership.active.where(account_id: @account.id, user_id: ids).pluck(:user_id)
      cw_ids = ::AccountUser.where(account_id: @account.id, user_id: ids).pluck(:user_id)
      (ws_ids + cw_ids).uniq
    end

    def sync_chatwoot_team_members!(team, user_ids)
      return unless team

      existing_ids = team.team_members.pluck(:user_id)
      to_add = user_ids - existing_ids
      to_remove = existing_ids - user_ids
      team.add_members(to_add) if to_add.any?
      team.remove_members(to_remove) if to_remove.any?
    end

    def sync_channel_routing_rules!(workgroup, attrs)
      return unless attrs.key?(:inbox_ids) && attrs[:inbox_ids].is_a?(Array)

      inbox_ids = ::Inbox.where(account_id: @account.id, id: attrs[:inbox_ids].map(&:to_i)).pluck(:id)
      workgroup.routing_rules.where.not(inbox_id: inbox_ids).destroy_all
      inbox_ids.each_with_index do |inbox_id, idx|
        rule = workgroup.routing_rules.find_or_initialize_by(account_id: @account.id, inbox_id: inbox_id)
        rule.name = "#{workgroup.name} — Inbox ##{inbox_id}" if rule.name.blank?
        rule.position = idx
        rule.enabled = true
        rule.save!
        ::Inbox.where(id: inbox_id, enable_auto_assignment: true).update_all(enable_auto_assignment: false)
      end
    end

    def sync_inbox_memberships!
      Omni::InboxMembershipSync.new(account: @account).sync!
    end

    def cast_bool(val, default: false)
      return default if val.nil?

      ActiveModel::Type::Boolean.new.cast(val)
    end

    def log_audit(action, resource_id, metadata, actor)
      Omni::AuditLog.record!(
        action: action, actor_user_id: actor&.id, account_id: @account.id,
        target_type: 'Omni::Workgroup', target_id: resource_id, metadata: metadata
      )
    end
  end
end
