# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Phase 11 A review: the locks around member changes and sign-in.
RSpec.describe 'Workspace member locking' do
  let!(:workspace) { Account.create!(name: 'Acme Lock Demo') }
  let!(:admin) { member!('admin') }
  let!(:agent) { member!('agent') }
  let(:actions) { Omni::MemberActions.new(account: workspace, actor: admin) }

  def member!(role)
    create(:user, account: workspace, role: role == 'admin' ? :administrator : :agent).tap do |user|
      Omni::WorkspaceMembership.create!(account: workspace, user: user, role: role)
    end
  end

  def membership_of(user)
    Omni::WorkspaceMembership.find_by!(account: workspace, user: user)
  end

  def account_locks(&)
    statements = []
    # The start is pinned: the invitation's own lock names accounts in a sub-select, which locks no account.
    subscriber = ->(*, payload) { statements << payload[:sql] if payload[:sql].match?(/\ASELECT "accounts"\.\*.*FOR /m) }
    ActiveSupport::Notifications.subscribed(subscriber, 'sql.active_record', &)
    statements
  end

  # Each fails if that action locks with a plain lock! (FOR UPDATE), or not at all.
  it 'locks the workspace FOR NO KEY UPDATE to change a role, remove, invite and accept' do
    allow(Omni::InvitationActions).to receive(:missing_settings).and_return([])
    inviting = Omni::InvitationActions.new(account: workspace, actor: admin)
    guest = create(:user, email: 'locked@demo.local')
    answer = Omni::InvitationAnswer.new(user: guest, claims: { email: guest.email, email_verified: true })
    locks = [
      account_locks { actions.change_role!(membership_of(agent), 'supervisor') },
      with_modified_env(FRONTEND_URL: 'https://omni.demo.test') do
        account_locks { inviting.create!(email: guest.email, name: 'Lock Demo', role: 'agent') }
      end,
      account_locks { answer.accept!(Omni::Invitation.find_by!(email: guest.email)) },
      account_locks { actions.remove_member!(membership_of(agent)) }
    ]

    expect(locks.map(&:size)).to eq([1, 1, 1, 1])
    expect(locks.flatten).to all(end_with('FOR NO KEY UPDATE'))
  end

  # Fails without membership.lock! in IdentityMapper#sync_account_membership!.
  it 'does not recreate the AccountUser when a removal commits during sign-in' do
    allow(Omni::WorkspaceMembership).to receive(:find_or_initialize_by).and_wrap_original do |original, *args|
      original.call(*args).tap do |stale|
        Omni::WorkspaceMembership.where(id: stale.id).update_all(removed_at: Time.current)
        AccountUser.where(account_id: workspace.id, user_id: agent.id).delete_all
      end
    end

    Omni::IdentityMapper.new(jit_provision: true, default_workspace_id: workspace.id).resolve!(
      issuer: 'https://kc.demo.local', subject: 'sub-race', email: agent.email, email_verified: true,
      name: agent.name, role: 'agent'
    )

    expect(AccountUser.where(account_id: workspace.id, user_id: agent.id)).to be_empty
  end
end
