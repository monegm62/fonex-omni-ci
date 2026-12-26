# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review 2026-12-26, B3: who may see a conversation was written in many places. One table, asked of all of them.
RSpec.describe 'Who sees which conversation and ticket', type: :model do
  let!(:account) { Account.create!(name: 'Acme Who Sees') }
  let!(:inbox) { Inbox.create!(account: account, name: 'Shared', channel: Channel::Api.create!(account: account)) }
  let!(:people) { %w[supervisor agent collaborator].index_with { |role| member!(role) } }
  let!(:mine) { workgroup!('Mine', people.values.map(&:id)) }
  let!(:other) { workgroup!('Other', []) }

  # The answer for each role: conversations of my workgroup, one of it that waits in another queue, one assigned to
  # me elsewhere, and somebody else's.
  everything = %i[team waiting_elsewhere assigned theirs]
  table = {
    ['supervisor', false] => everything,
    ['agent', false] => everything,
    ['collaborator', false] => %i[team waiting_elsewhere],
    ['supervisor', true] => %i[team waiting_elsewhere assigned],
    ['agent', true] => %i[team waiting_elsewhere assigned],
    ['collaborator', true] => %i[team waiting_elsewhere]
  }

  def member!(role)
    user!(role).tap do |user|
      AccountUser.create!(account: account, user: user, role: :agent)
      Omni::WorkspaceMembership.create!(account: account, user: user, role: role)
      InboxMember.create!(inbox: inbox, user: user)
    end
  end

  def user!(name)
    User.create!(email: "sees.#{name}@demo.local", name: name, password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
  end

  def workgroup!(name, member_ids)
    Omni::WorkgroupManager.new(account: account).create!(attrs: { name: name, priority: 2, member_ids: member_ids })
  end

  def conversation!(group, assignee: nil)
    contact = Contact.create!(account: account, name: 'Demo Customer')
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.uuid)
    # Chatwoot drops an assignee outside the team when the team is set, so the person comes after it.
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                         team_id: group.chatwoot_team_id).tap { |conversation| conversation.update!(assignee: assignee) if assignee }
  end

  def ticket!(**attrs)
    Omni::Ticket.create!(account: account, subject: 'Demo', created_by_user: people['agent'], **attrs)
  end

  table.each do |(role, limit), expected|
    describe "#{role}, workgroup limit #{limit ? 'on' : 'off'}" do
      let(:user) { people[role] }
      let(:scope) { { account: account, user: user, role: role } }
      let!(:conversations) do
        { team: conversation!(mine), waiting_elsewhere: conversation!(mine), assigned: conversation!(other, assignee: user),
          theirs: conversation!(other) }
      end

      before do
        Omni::QueueEntry.create!(account: account, conversation: conversations[:waiting_elsewhere], workgroup: other, status: 'queued',
                                 priority: 2, enqueued_at: Time.current)
        Omni::WorkspaceSetting.find_or_create_by!(account: account).update!(filter_by_assigned_workgroup: limit)
      end

      def seen
        conversations.select { |_name, conversation| yield conversation }.keys
      end

      it 'is the same in the Inbox, the live updates, the mentions and the comment screens' do
        inbox_ids = Omni::InboxQueryService.new(**scope).accessible_relation.pluck(:id)
        comment_ids = Omni::CommentVisibility.conversations(**scope).pluck(:id)

        expect(seen { |conversation| inbox_ids.include?(conversation.id) }).to eq(expected)
        expect(seen { |conversation| comment_ids.include?(conversation.id) }).to eq(expected)
        expect(seen { |conversation| Omni::ConversationAudience.new(conversation).users.exists?(user.id) }).to eq(expected)
        if role == 'collaborator'
          expect(seen { |conversation| Omni::CollaboratorCable.may_notify?(account.id, user.id, conversation) }).to eq(expected)
        else
          token = [user.pubsub_token]
          expect(seen { |conversation| Omni::CollaboratorCable.within_workgroups(conversation, token) == token }).to eq(expected)
        end
      end

      if role == 'supervisor'
        it 'is the same in the Monitor: its list, its numbers and its actions' do
          query = Omni::MonitorInteractionsQuery.new(**scope)
          listed = query.execute[:interactions].pluck(:id)
          opens = lambda do |conversation|
            query.accessible_conversation!(conversation.id).present?
          rescue Omni::InboxActionService::ForbiddenError
            false
          end

          expect(seen { |conversation| listed.include?(conversation.id) }).to eq(expected)
          expect(seen(&opens)).to eq(expected)
          counted = Omni::MonitorAggregator.new(**scope).overview[:overview]
          expect(counted.values_at(:queued, :pending, :active).sum).to eq(expected.size)
        end

        it 'counts the late ones of the same list, and names no workgroup outside the limit' do
          Omni::WorkspaceSetting.find_by!(account: account).update!(sla_enabled: true)
          conversations.each_value do |conversation|
            Omni::SlaConversation.create!(account_id: account.id, conversation_id: conversation.id, workgroup_id: other.id,
                                          cycle_started_at: 1.hour.ago, due_at: 1.minute.ago)
          end
          rows = Omni::MonitorInteractionsQuery.new(**scope).execute[:interactions].index_by { |row| row[:id] }
          names = conversations.slice(*expected).transform_values { |conversation| rows[conversation.id][:workgroup]&.dig(:name) }

          expect(Omni::MonitorAggregator.new(**scope).overview[:overview][:late]).to eq(expected.size)
          unlimited = { team: 'Mine', waiting_elsewhere: 'Other', assigned: 'Other', theirs: 'Other' }
          expect(names).to eq(limit ? { team: 'Mine', waiting_elsewhere: 'Mine', assigned: nil } : unlimited)
        end

        # Reports are about workgroups, not about single conversations.
        it 'is the own workgroups in the reports' do
          expect(Omni::Reports::ScopeContext.new(**scope).restricted_workgroup_ids).to eq(limit ? [mine.id] : nil)
        end
      end

      it 'is the same for a ticket through its conversation, and who sees a ticket may edit it' do
        linked = conversations.transform_values { |conversation| ticket!(conversation: conversation) }
        Omni::Ticket.where(account: account).update_all(created_by_user_id: member_nobody.id)
        ids = Omni::TicketQueryService.new(**scope).visible_relation.pluck(:id)
        service = Omni::TicketService.new(**scope)

        expect(linked.select { |_name, ticket| ids.include?(ticket.id) }.keys).to eq(expected)
        expect(linked.select { |_name, ticket| service.can_edit?(ticket.reload) }.keys).to eq(expected)
      end

      # A deleted file is gone for good: an agent needs a link of their own to the ticket.
      it 'removes files only from the tickets this role may clean up' do
        linked = conversations.transform_values { |conversation| ticket!(conversation: conversation) }
        Omni::Ticket.where(account: account).update_all(created_by_user_id: member_nobody.id)
        service = Omni::TicketService.new(**scope)
        allowed = { 'agent' => %i[assigned], 'supervisor' => limit ? [] : expected, 'collaborator' => expected }.fetch(role)

        expect(linked.select { |_name, ticket| service.can_delete_attachments?(ticket.reload) }.keys).to eq(allowed)
      end

      it 'opens a ticket of the own workgroup, and none of another' do
        own = ticket!(workgroup: mine)
        foreign = ticket!(workgroup: other)
        Omni::Ticket.where(account: account).update_all(created_by_user_id: member_nobody.id)
        everybody = role == 'supervisor' && !limit
        service = Omni::TicketService.new(**scope)

        # An agent without a link of their own to the ticket sees neither, as before.
        expect(service.can_edit?(own.reload)).to be(role != 'agent')
        expect(service.can_edit?(foreign.reload)).to be(everybody)
      end
    end
  end

  def member_nobody
    @member_nobody ||= user!('nobody')
  end
end
