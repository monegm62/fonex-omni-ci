# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A Collaborator reads only their workgroups, so no ActionCable payload that
# Chatwoot sends to every InboxMember (or to the whole account) may reach them.
RSpec.describe Omni::CollaboratorCable do
  let!(:account) { Account.create!(name: 'Acme Cable Demo') }
  let!(:other_account) { Account.create!(name: 'Acme Cable Demo B') }
  let!(:admin) { member!(account, 'admin') }
  let!(:agent) { member!(account, 'agent') }
  let!(:collab) { member!(account, 'collaborator') }
  let!(:inbox) { inbox_for(account) }
  let!(:workgroup) { workgroup!('Cable WG', [agent, collab]) }
  let!(:conversation) { conversation!(workgroup.chatwoot_team_id) }
  let(:sent) { [] }

  before do
    Current.reset
    allow(ActionCableBroadcastJob).to receive(:perform_later) { |*args, **| sent << args }
  end

  def member!(workspace, role, user: nil)
    user ||= create(:user, account: workspace, role: role == 'admin' ? :administrator : :agent)
    AccountUser.find_or_create_by!(account: workspace, user: user) { |au| au.role = :agent }
    Omni::WorkspaceMembership.create!(account: workspace, user: user, role: role)
    user
  end

  def inbox_for(workspace)
    create(:inbox, account: workspace).tap do |inbox|
      [agent, collab].each { |user| InboxMember.create!(inbox: inbox, user: user) }
    end
  end

  def workgroup!(name, users)
    Omni::WorkgroupManager.new(account: account).create!(
      attrs: { name: name, priority: 1, inbox_ids: [inbox.id], member_ids: users.map(&:id) }
    )
  end

  def conversation!(team_id)
    # Routing moves a new conversation to the inbox's first workgroup, so the team is set afterwards.
    create(:conversation, account: account, inbox: inbox, team_id: team_id)
      .tap { |conv| conv.reload.update!(team_id: team_id) }
  end

  def message_event(conv)
    message = create(:message, account: account, inbox: inbox, conversation: conv)
    sent.clear
    ActionCableListener.instance.message_created(Events::Base.new(:'message.created', Time.zone.now, message: message))
  end

  def tokens_for(event)
    sent.select { |args| args[1] == event }.flat_map(&:first)
  end

  # Fails without ListenerFilter#broadcast and #broadcast_message_event.
  it 'sends a Collaborator the content-free refetch event instead of the message' do
    message_event(conversation)

    expect(tokens_for('message.created')).to include(agent.pubsub_token, admin.pubsub_token)
    expect(tokens_for('message.created')).not_to include(collab.pubsub_token)
    refetch = sent.find { |args| args[1] == 'omni.conversation.changed' }
    expect(refetch.first).to eq([collab.pubsub_token])
    expect(refetch.last).to eq(account_id: account.id, conversation_id: conversation.display_id)
  end

  # Fails if notify! drops the workgroup filter.
  it 'sends nothing to a Collaborator for a conversation outside their workgroups' do
    message_event(conversation!(workgroup!('Other WG', [agent]).chatwoot_team_id))

    expect(sent.flat_map(&:first)).not_to include(collab.pubsub_token)
  end

  # Fails if the role is looked up per user instead of per account.
  it 'keeps full payloads in a workspace where the same person is an agent' do
    member!(other_account, 'agent', user: collab)

    expect(described_class.without_collaborators(other_account.id, [collab.pubsub_token])).to eq([collab.pubsub_token])
    expect(described_class.without_collaborators(account.id, [collab.pubsub_token])).to eq([])
  end

  # Fails if collaborator_users reads only the membership role.
  it 'treats a token-capped agent as a Collaborator', :keycloak_ceiling do
    Omni::OidcIdentity.create!(user: agent, issuer: 'https://kc.demo.local', subject: 'cable-capped', omni_role: 'collaborator')

    message_event(conversation)

    expect(tokens_for('message.created')).not_to include(agent.pubsub_token)
  end

  # Fails without ListenerFilter#broadcast: mentions are addressed to the user directly.
  it 'does not push a mention payload to a Collaborator' do
    ActionCableListener.instance.conversation_mentioned(
      Events::Base.new(:'conversation.mentioned', Time.zone.now, conversation: conversation, user: collab)
    )

    expect(tokens_for('conversation.mentioned')).to be_empty
  end

  # Fails without the filter in CampaignReplyMessageInserter#broadcast!.
  it 'keeps the campaign reply insert away from a Collaborator' do
    message = create(:message, account: account, inbox: inbox, conversation: conversation)
    sent.clear

    Omni::CampaignReplyMessageInserter.new(message: message, recipient: nil).broadcast!(message)

    expect(tokens_for('message.created')).to include(agent.pubsub_token)
    expect(tokens_for('message.created')).not_to include(collab.pubsub_token)
  end

  # Fails without the `reconnect` broadcast in MemberActions#after_role_change!.
  it 'closes the open socket when a member is demoted to Collaborator' do
    allow(ActionCable.server).to receive(:broadcast)

    Omni::MemberActions.new(account: account, actor: admin)
                       .change_role!(Omni::WorkspaceMembership.find_by!(account: account, user: agent), 'collaborator')

    expect(ActionCable.server).to have_received(:broadcast)
      .with(RoomChannel.account_user_stream(account.id, agent.id), { event: 'account_user.role_changed' })
  end

  # Item 7: the broadcast path remembers "no Collaborators" for a few seconds.
  describe 'the Collaborator flag' do
    let(:plain) { Account.create!(name: 'Acme Cable Demo C') }
    let(:person) { create(:user, account: plain) }
    let!(:membership) { Omni::WorkspaceMembership.create!(account: plain, user: person, role: 'agent') }

    before { Redis::Alfred.delete(Omni::CollaboratorPresence.key(plain.id)) }

    def filtered
      described_class.without_collaborators(plain.id, [person.pubsub_token])
    end

    it 'does not look for Collaborators again while the flag is fresh' do
      filtered
      expect(Omni::WorkspaceMembership).not_to receive(:collaborator_users)
      expect(filtered).to eq([person.pubsub_token])
    end

    it 'sees a demotion at once' do
      filtered
      membership.update!(role: 'collaborator')
      expect(filtered).to eq([])
    end

    it 'sees a token capped to Collaborator at once', :keycloak_ceiling do
      filtered
      Omni::OidcIdentity.create!(user: person, issuer: 'https://kc.demo.local', subject: 'flag-capped', omni_role: 'collaborator')
      expect(filtered).to eq([])
    end

    it 'sees a token-capped person who joins as an agent at once', :keycloak_ceiling do
      invited = create(:user, account: other_account)
      Omni::OidcIdentity.create!(user: invited, issuer: 'https://kc.demo.local', subject: 'flag-invited', omni_role: 'collaborator')
      Redis::Alfred.delete(Omni::CollaboratorPresence.key(plain.id))
      filtered

      AccountUser.create!(account: plain, user: invited, role: :agent)
      Omni::WorkspaceMembership.create!(account: plain, user: invited, role: 'agent')

      expect(described_class.without_collaborators(plain.id, [invited.pubsub_token])).to eq([])
    end

    it 'filters when Redis cannot be read' do
      membership.update!(role: 'collaborator')
      allow(Redis::Alfred).to receive(:get).and_raise(Redis::CannotConnectError)
      expect(filtered).to eq([])
    end
  end

  # Item 9: mention and participant notifications follow the same workgroup rule.
  describe 'notifications' do
    def notify(user, conv, type)
      NotificationBuilder.new(notification_type: type, user: user, account: account, primary_actor: conv).perform
    end

    it 'gives a Collaborator none for a conversation outside their workgroups' do
      outside = conversation!(workgroup!('Elsewhere', [agent]).chatwoot_team_id)

      %w[conversation_mention participating_conversation_new_message].each do |type|
        expect(notify(collab, outside, type)).to be_nil
        expect(notify(collab, conversation, type)).to be_present
        expect(notify(agent, outside, type)).to be_present
      end
    end
  end

  # Item 9: a removed member's socket closes before their chats are routed on.
  it 'closes the sockets of a removed member before rerouting' do
    order = []
    allow(Omni::AccessInvalidation).to receive(:publish!) { order << :invalidated }
    allow_any_instance_of(Omni::RoutingEngine).to receive(:route_released!) { order << :rerouted }

    Omni::MemberActions.new(account: account, actor: admin)
                       .remove_member!(Omni::WorkspaceMembership.find_by!(account: account, user: agent))

    expect(order).to eq(%i[invalidated rerouted])
  end

  describe RoomChannel, type: :channel do
    before { stub_connection }

    def listen_as(person)
      subscribe(user_id: person.id, pubsub_token: person.pubsub_token, account_id: account.id)
      perform :sign_in, token: OmniJwtTestHelper.build_token('sub' => "sub-#{person.id}", 'email' => person.email, 'name' => person.name)
    end

    # Fails without the `unless` on stream_from in RoomChannel#ensure_stream.
    it 'does not stream account-wide contact events to a Collaborator' do
      listen_as(collab)

      expect(subscription).to have_stream_from(collab.pubsub_token)
      expect(subscription).to have_stream_from(described_class.account_user_stream(account.id, collab.id))
      expect(subscription).not_to have_stream_from("account_#{account.id}")
    end

    it 'still streams them to an agent' do
      listen_as(agent)

      expect(subscription).to have_stream_from("account_#{account.id}")
    end
  end

  describe 'with "Filter by assigned workgroup" on (security review 2026-12-25, finding 5)' do
    let!(:outsider) { member!(account, 'agent').tap { |user| InboxMember.create!(inbox: inbox, user: user) } }
    let!(:assignee) { member!(account, 'agent').tap { |user| InboxMember.create!(inbox: inbox, user: user) } }

    def limit!(value: true)
      Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id).update!(filter_by_assigned_workgroup: value)
    end

    it 'sends a message only to the workgroup, the assignee and the admins' do
      conversation.update!(assignee: assignee)
      limit!
      message_event(conversation)
      expect(tokens_for('message.created')).to include(agent.pubsub_token, assignee.pubsub_token, admin.pubsub_token)
      expect(tokens_for('message.created')).not_to include(outsider.pubsub_token)
    end

    it 'sends it to every member of the channel when the limit is off' do
      limit!(value: false)
      message_event(conversation)
      expect(tokens_for('message.created')).to include(outsider.pubsub_token)
    end

    it 'tells the people a transfer left out to read their list again, without any content' do
      limit!
      second = workgroup!('Second WG', [outsider])
      conversation.reload.update!(team_id: second.chatwoot_team_id)
      sent.clear
      changes = { 'team_id' => [workgroup.chatwoot_team_id, second.chatwoot_team_id] }
      event = Events::Base.new(:'team.changed', Time.zone.now, conversation: conversation, changed_attributes: changes)
      ActionCableListener.instance.team_changed(event)
      expect(tokens_for('team.changed')).to include(outsider.pubsub_token)
      expect(tokens_for('team.changed')).not_to include(agent.pubsub_token)
      left_out = sent.select { |args| args[1] == 'omni.conversation.changed' }
      expect(left_out.flat_map(&:first)).to contain_exactly(agent.pubsub_token, collab.pubsub_token)
      expect(left_out.map(&:last)).to all(eq(account_id: account.id, conversation_id: conversation.display_id))
    end
  end
end
