# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::IdentityMapper do
  let!(:workspace) { Account.create!(name: 'Acme Demo') }
  let(:mapper) { described_class.new(jit_provision: true, default_workspace_id: workspace.id) }

  let(:base_claims) do
    {
      issuer: 'http://localhost:8088/auth/realms/fonex-omni',
      subject: 'sub-new-user-1',
      email: 'new.supervisor@demo.local',
      email_verified: true,
      name: 'Supervisor Demo',
      role: 'supervisor'
    }
  end

  it 'JIT-provisions a Chatwoot user, links OIDC identity, and maps supervisor to Chatwoot agent + omni supervisor' do
    user, identity = mapper.resolve!(base_claims)

    expect(user).to be_persisted
    expect(user.email).to eq('new.supervisor@demo.local')
    expect(identity.omni_role).to eq('supervisor')

    account_user = AccountUser.find_by!(account: workspace, user: user)
    expect(account_user.role).to eq('agent')

    membership = Omni::WorkspaceMembership.find_by!(account: workspace, user: user)
    expect(membership.role).to eq('supervisor')
  end

  it 'maps omni admin role to Chatwoot administrator' do
    user, identity = mapper.resolve!(base_claims.merge(subject: 'sub-admin-1', email: 'adm@demo.local', role: 'admin'))

    expect(identity.omni_role).to eq('admin')
    expect(AccountUser.find_by!(account: workspace, user: user).role).to eq('administrator')
  end

  it 'links an existing Chatwoot user by verified email without duplicating the user' do
    existing = User.create!(
      email: 'existing@demo.local',
      name: 'Old Name',
      password: 'Password123!',
      confirmed_at: Time.current
    )
    AccountUser.create!(account: workspace, user: existing, role: :agent)

    strict_workspace_mapper = described_class.new(jit_provision: true, default_workspace_id: nil)
    user, identity = strict_workspace_mapper.resolve!(
      base_claims.merge(subject: 'sub-existing', email: 'EXISTING@demo.local', name: 'Updated Name')
    )

    expect(user.id).to eq(existing.id)
    expect(user.reload.name).to eq('Updated Name')
    expect(identity.subject).to eq('sub-existing')
  end

  it 'rejects unverified email tokens and does not link an existing Chatwoot user' do
    existing = User.create!(
      email: 'victim@demo.local',
      name: 'Victim Demo',
      password: 'Password123!',
      confirmed_at: Time.current
    )
    AccountUser.create!(account: workspace, user: existing, role: :administrator)

    expect do
      mapper.resolve!(base_claims.merge(subject: 'sub-attacker', email: 'victim@demo.local', email_verified: false))
    end.to raise_error(Omni::IdentityMapper::MappingError, /verified/i)

    expect(Omni::OidcIdentity.where(user_id: existing.id)).not_to exist
  end

  it 'provisions neither user nor membership for a stranger with no omni_* role' do
    expect do
      mapper.resolve!(base_claims.merge(subject: 'sub-norole', email: 'norole@demo.local', role: nil))
    end.to raise_error(Omni::IdentityMapper::MappingError, /workspace/i)

    expect(User.find_by(email: 'norole@demo.local')).to be_nil
    expect(Omni::OidcIdentity.find_by(subject: 'sub-norole')).to be_nil
  end

  it 'rejects users with no workspace membership when no default workspace is configured' do
    no_default_mapper = described_class.new(jit_provision: true, default_workspace_id: nil)

    expect do
      no_default_mapper.resolve!(base_claims.merge(subject: 'sub-noworkspace', email: 'noworkspace@demo.local'))
    end.to raise_error(Omni::IdentityMapper::MappingError, /workspace/i)

    expect(User.find_by(email: 'noworkspace@demo.local')).to be_nil
    expect(Account.count).to eq(1)
  end

  it 'keeps repeat requests within SYNC_TTL read-only with zero database writes' do
    _user, identity = mapper.resolve!(base_claims)
    original_synced_at = identity.reload.last_synced_at

    write_queries = []
    subscriber = lambda do |_name, _start, _finish, _id, payload|
      sql = payload[:sql].to_s
      write_queries << sql if sql.match?(/\A\s*(INSERT|UPDATE|DELETE)\b/i)
    end

    ActiveSupport::Notifications.subscribed(subscriber, 'sql.active_record') do
      mapper.resolve!(base_claims)
    end

    expect(write_queries).to be_empty
    expect(identity.reload.last_synced_at).to eq(original_synced_at)
  end

  describe 'per-workspace roles (old-phases review 4)' do
    let!(:other_workspace) { Account.create!(name: 'Other Demo') }

    it 'sets the role from the token only when a membership is created, never on later syncs' do
      user, = mapper.resolve!(base_claims.merge(role: 'agent'))
      # The user is an agent in workspace A and an administrator in workspace B.
      AccountUser.create!(account: other_workspace, user: user, role: :administrator)
      Omni::WorkspaceMembership.create!(account: other_workspace, user: user, role: 'admin')

      Omni::OidcIdentity.find_by!(user_id: user.id).update!(last_synced_at: 1.hour.ago)
      mapper.resolve!(base_claims.merge(role: 'supervisor'))

      expect(Omni::WorkspaceMembership.find_by!(account: workspace, user: user).role).to eq('agent')
      expect(Omni::WorkspaceMembership.find_by!(account: other_workspace, user: user).role).to eq('admin')
      expect(AccountUser.find_by!(account: workspace, user: user).role).to eq('agent')
      expect(AccountUser.find_by!(account: other_workspace, user: user).role).to eq('administrator')
      expect(Omni::OidcIdentity.find_by!(user_id: user.id).omni_role).to eq('supervisor')
    end

    it 'does not provision people at sign-in in production unless told to' do
      allow(Rails.env).to receive(:production?).and_return(true)
      expect { described_class.new.resolve!(base_claims) }.to raise_error(Omni::IdentityMapper::MappingError, /JIT/)
    end

    it 'never demotes an existing Chatwoot administrator when it first links them' do
      existing = User.create!(email: 'cw.admin@demo.local', name: 'CW Admin', password: 'Password123!',
                              confirmed_at: Time.current)
      AccountUser.create!(account: workspace, user: existing, role: :administrator)

      user, = mapper.resolve!(base_claims.merge(subject: 'sub-cw-admin', email: 'cw.admin@demo.local', role: 'agent'))

      expect(user.id).to eq(existing.id)
      expect(AccountUser.find_by!(account: workspace, user: existing).role).to eq('administrator')
      expect(Omni::WorkspaceMembership.find_by!(account: workspace, user: existing).role).to eq('agent')
    end
  end

  it 'puts nobody into the default workspace without JIT, also not a known person' do
    known = User.create!(email: 'known@demo.local', name: 'Known Demo', password: 'Password123!', confirmed_at: Time.current)
    strict = described_class.new(jit_provision: false, default_workspace_id: workspace.id)

    strict.resolve!(base_claims.merge(subject: 'sub-known', email: 'known@demo.local', role: 'admin'))

    expect(Omni::WorkspaceMembership.where(user: known)).not_to exist
    expect(AccountUser.where(user: known)).not_to exist
  end

  it 'raises MappingError when JIT provisioning is disabled and user does not exist' do
    strict_mapper = described_class.new(jit_provision: false, default_workspace_id: workspace.id)
    expect { strict_mapper.resolve!(base_claims) }.to raise_error(Omni::IdentityMapper::MappingError)
  end
end
