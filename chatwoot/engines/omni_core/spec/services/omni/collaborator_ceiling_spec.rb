# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# With the ceiling switch on (Omni::Rbac.keycloak_ceiling?), a Keycloak token capped at
# omni_collaborator over an agent membership acts as a Collaborator outside a request too:
# never Ready, routed, counted or assigned. Without it only the membership role counts.
RSpec.describe 'Collaborator token ceiling outside requests', :keycloak_ceiling do
  let!(:account) { Account.create!(name: 'Acme Capped Demo') }
  let!(:agent) { create(:user, account: account, role: :agent) }
  let!(:inbox) { create(:inbox, account: account) }
  let!(:workgroup) do
    InboxMember.create!(inbox: inbox, user: agent)
    Omni::WorkspaceMembership.create!(account: account, user: agent, role: 'agent')
    Omni::WorkgroupManager.new(account: account).create!(
      attrs: { name: 'Capped WG', priority: 1, inbox_ids: [inbox.id], member_ids: [agent.id] }
    )
  end

  def cap!
    Omni::OidcIdentity.create!(user: agent, issuer: 'https://kc.demo.local', subject: 'capped', omni_role: 'collaborator')
  end

  def force_ready!
    Omni::AgentState.find_or_initialize_by(account_id: account.id, user_id: agent.id)
                    .update!(state: 'ready', since: Time.current)
  end

  it 'has no effect without the switch' do
    ENV.delete('OMNI_KEYCLOAK_ROLE_CEILING')
    cap!

    Omni::AgentStateService.new(account: account).transition!(user: agent, state: 'ready')
    conversation = create(:conversation, account: account, inbox: inbox)

    expect(Omni::WorkspaceMembership.collaborator?(account.id, agent.id)).to be(false)
    expect(Omni::RoutingEngine.new(account: account).route_conversation!(conversation, workgroup: workgroup).assigned_user_id)
      .to eq(agent.id)
  end

  # Fails if AgentStateService checks only the membership role.
  it 'cannot switch to Ready' do
    cap!

    expect { Omni::AgentStateService.new(account: account).transition!(user: agent, state: 'ready') }
      .to raise_error(Omni::AgentStateService::TransitionError, /Collaborators/)
  end

  # Fails if RoutingCandidateSelector or MonitorRowBuilder check only the membership role.
  it 'is neither routed to nor counted Ready, even with a Ready row left in the database' do
    cap!
    force_ready!

    conversation = create(:conversation, account: account, inbox: inbox)
    entry = Omni::RoutingEngine.new(account: account).route_conversation!(conversation, workgroup: workgroup)
    counts = Omni::MonitorRowBuilder.new(account: account).send(:workgroup_member_readiness_counts, [workgroup])

    expect(entry.assigned_user_id).to be_nil
    expect(counts[workgroup.id][:ready]).to eq(0)
  end

  # Fails if InboxTransferService checks only the membership role.
  it 'cannot be transferred a conversation' do
    cap!
    conversation = create(:conversation, account: account, inbox: inbox)

    expect do
      Omni::InboxTransferService.new(account: account, user: agent)
                                .transfer!(conversation, target_type: 'agent', target_id: agent.id)
    end.to raise_error(Omni::InboxActionService::ValidationError, /Collaborators cannot be assigned/)
  end
end
