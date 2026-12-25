# frozen_string_literal: true

module Omni
  # Builds minimal, RBAC-scoped picker options for Ticketing filters and New/Edit Ticket forms
  # without exposing admin workspace-member metadata to agents.
  class TicketOptionsBuilder
    def initialize(account:, user:, role:)
      @account = account
      @user = user
      @role = role.to_s
    end

    def build
      wgs = visibility_scope.scope_workgroups(Omni::Workgroup.for_account(@account.id))
                            .includes(:workgroup_members).order(:name)
      tpl_service = Omni::CustomFieldTemplateService.new(account: @account, user: @user)
      templates = tpl_service.list(entity_type: 'ticket', active: true)

      {
        types: Omni::Ticket::TICKET_TYPES,
        priorities: Omni::Ticket::PRIORITIES,
        statuses: Omni::Ticket::STATUSES,
        channels: accessible_inboxes.map { |inbox| serialize_channel(inbox) },
        workgroups: wgs.map { |wg| { id: wg.id, name: wg.name, member_user_ids: wg.workgroup_members.map(&:user_id) } },
        assignees: build_assignees(wgs),
        custom_field_templates: templates.map { |t| tpl_service.serialize(t) }
      }
    end

    private

    def visibility_scope
      @visibility_scope ||= Omni::WorkgroupVisibilityScope.new(account: @account, user: @user, role: @role)
    end

    def accessible_inboxes
      return @account.inboxes.order(:name) if Omni::Rbac.at_least?(@role, 'supervisor')

      @account.inboxes.joins(:inbox_members).where(inbox_members: { user_id: @user.id }).order(:name)
    end

    def serialize_channel(inbox)
      cfg = Omni::ChannelConfig.find_by(account_id: @account.id, inbox_id: inbox.id)
      {
        inbox_id: inbox.id,
        name: inbox.name,
        channel_kind: cfg&.channel_kind || inbox.channel_type.demodulize.underscore
      }
    end

    def build_assignees(workgroups)
      wg_by_user = workgroup_ids_by_user(workgroups)
      inbox_by_user = inbox_ids_by_user
      allowed_ids = visibility_scope.restricted? ? (wg_by_user.keys + [@user.id]).uniq : nil

      Omni::WorkspaceMembership.active.where(account_id: @account.id).includes(:user).order(:id).filter_map do |membership|
        serialize_assignee(membership.user, allowed_ids, wg_by_user, inbox_by_user)
      end
    end

    def workgroup_ids_by_user(workgroups)
      Hash.new { |h, k| h[k] = [] }.tap do |map|
        workgroups.each { |wg| wg.workgroup_members.each { |m| map[m.user_id] << wg.id } }
      end
    end

    def inbox_ids_by_user
      ::InboxMember.joins(:inbox).where(inboxes: { account_id: @account.id })
                   .pluck(:user_id, :inbox_id)
                   .each_with_object(Hash.new { |h, k| h[k] = [] }) { |(uid, iid), acc| acc[uid] << iid }
    end

    def serialize_assignee(user, allowed_ids, wg_by_user, inbox_by_user)
      return nil unless user
      return nil if allowed_ids && !allowed_ids.include?(user.id)

      {
        id: user.id, name: user.name, initials: initials_for(user.name),
        workgroup_ids: wg_by_user[user.id], inbox_ids: inbox_by_user[user.id]
      }
    end

    def initials_for(name)
      parts = name.to_s.strip.split(/\s+/)
      return 'U' if parts.empty?

      parts.first(2).map { |part| part[0].upcase }.join
    end
  end
end
