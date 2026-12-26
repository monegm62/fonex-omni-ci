# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../../db/migrate/20270105110000_apply_keycloak_ceiling_to_memberships'

# Without this step, removing the Keycloak role ceiling would give some people more rights.
RSpec.describe ApplyKeycloakCeilingToMemberships do
  let!(:account) { Account.create!(name: 'Acme Lowering Demo') }
  let!(:other_account) { Account.create!(name: 'Other Lowering Demo') }

  def person(membership_role, keycloak_role, account: self.account, **attrs)
    user = create(:user, account: account, role: membership_role == 'admin' ? :administrator : :agent)
    if keycloak_role
      Omni::OidcIdentity.create!(user: user, issuer: 'https://kc.demo.local', subject: "low-#{user.id}", omni_role: keycloak_role)
    end
    Omni::WorkspaceMembership.create!(account: account, user: user, role: membership_role, **attrs)
  end

  def migrate!
    described_class.new.suppress_messages { described_class.new.tap(&:up) }
  end

  it 'stores the role each person acts with today and raises nobody' do
    ranks = %w[admin supervisor agent collaborator]
    people = ranks.product(ranks).to_h { |stored, keycloak| [person(stored, keycloak), [stored, keycloak]] }

    migrate!

    people.each do |membership, (stored, keycloak)|
      expect(membership.reload.role).to eq([stored, keycloak].max_by { |role| ranks.index(role) }), "#{stored} capped by #{keycloak}"
    end
  end

  it 'lowers the person in every workspace, with the Chatwoot role, and writes the old role down' do
    membership = person('admin', 'supervisor')
    AccountUser.create!(account: other_account, user: membership.user, role: :administrator)
    elsewhere = Omni::WorkspaceMembership.create!(account: other_account, user: membership.user, role: 'admin')

    migrate!

    expect([membership, elsewhere].map { |m| m.reload.role }).to eq(%w[supervisor supervisor])
    expect(AccountUser.where(user: membership.user).pluck(:role).uniq).to eq(['agent'])
    rows = Omni::AuditLog.where(action: 'member.role_changed')
    expect(rows.pluck(:account_id)).to contain_exactly(account.id, other_account.id)
    expect(rows.first.metadata).to eq('user_id' => membership.user_id, 'email' => membership.user.email, 'old_role' => 'admin',
                                      'new_role' => 'supervisor', 'reason' => 'ceiling_removed')
  end

  it 'takes a new Collaborator out of routing, in this workspace only' do
    membership = person('agent', 'collaborator')
    workgroup = Omni::WorkgroupManager.new(account: account).create!(
      attrs: { name: 'Lowering WG', priority: 1, member_ids: [membership.user_id] }
    )
    member = Omni::WorkgroupMember.find_by!(workgroup_id: workgroup.id, user_id: membership.user_id)
    member.update!(routable: true)

    migrate!

    expect(member.reload.routable).to be(false)
  end

  it 'leaves removed members and people who never signed in as they are, and runs twice safely' do
    removed = person('admin', 'agent', removed_at: 1.day.ago)
    invited = person('supervisor', nil)
    person('admin', 'agent')

    2.times { migrate! }

    expect(removed.reload.role).to eq('admin')
    expect(invited.reload.role).to eq('supervisor')
    expect(Omni::AuditLog.where(action: 'member.role_changed').count).to eq(1)
  end
end
