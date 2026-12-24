# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 slice S1 (owner decisions 2026-12-18): an Admin manages the members
# of the current workspace — list, invite, change role, remove — with the three
# roles agent/supervisor/admin. Removal leaves a removed_at mark that sign-in
# must never undo; an invited member is linked at first Keycloak sign-in only
# when the token email is verified.
RSpec.describe 'Omni API v1 — Workspace members (Phase 11 S1)', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Members Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def token_for(role, sub:, email:, name: 'Members Demo', email_verified: true)
    OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => name,
      'email_verified' => email_verified, 'omni_roles' => ["omni_#{role}"]
    )
  end

  def headers_for(token)
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
  end

  # Provisions the user in the workspace through sign-in (JIT), like the other specs.
  def provision!(role, sub:, email:, name: 'Members Demo')
    headers = headers_for(token_for(role, sub: sub, email: email, name: name))
    get '/api/omni/v1/me', headers: headers
    expect(response).to have_http_status(:ok)
    headers
  end

  def admin_headers
    @admin_headers ||= provision!('admin', sub: 'sub-members-admin', email: 'members.admin@demo.local', name: 'Admin Demo')
  end

  def membership_for(email)
    Omni::WorkspaceMembership.find_by!(account_id: workspace.id, user: User.find_by!(email: email))
  end

  def invite!(email:, name: 'Invited Demo', role: 'agent', headers: admin_headers)
    post '/api/omni/v1/members', params: { name: name, email: email, role: role }, headers: headers, as: :json
  end

  describe 'GET /members' do
    it 'lists active members with name, email, role and last activity for an Admin' do
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local', name: 'Agent Demo')
      invite!(email: 'members.invited@demo.local', name: 'Invited Demo', role: 'supervisor')
      expect(response).to have_http_status(:created)

      get '/api/omni/v1/members', headers: admin_headers

      expect(response).to have_http_status(:ok)
      members = response.parsed_body['members']
      expect(members.map { |m| m['email'] }).to contain_exactly(
        'members.admin@demo.local', 'members.agent@demo.local', 'members.invited@demo.local'
      )
      agent = members.find { |m| m['email'] == 'members.agent@demo.local' }
      expect(agent).to include('name' => 'Agent Demo', 'role' => 'agent', 'initials' => 'AD')
      expect(agent).not_to have_key('status')
      expect(agent).not_to have_key('title')
      expect(agent['user_id']).to eq(User.find_by!(email: 'members.agent@demo.local').id)
      expect(agent['last_activity_at']).to be_present
      invited = members.find { |m| m['email'] == 'members.invited@demo.local' }
      expect(invited).to include('role' => 'supervisor')
      expect(invited['last_activity_at']).to be_nil
    end

    it 'filters by search text and by role' do
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local', name: 'Agent Demo')
      invite!(email: 'members.invited@demo.local', name: 'Invited Demo', role: 'supervisor')

      get '/api/omni/v1/members', params: { q: 'invited' }, headers: admin_headers
      expect(response.parsed_body['members'].map { |m| m['email'] }).to eq(['members.invited@demo.local'])

      get '/api/omni/v1/members', params: { q: 'Agent' }, headers: admin_headers
      expect(response.parsed_body['members'].map { |m| m['email'] }).to eq(['members.agent@demo.local'])

      get '/api/omni/v1/members', params: { role: 'supervisor' }, headers: admin_headers
      expect(response.parsed_body['members'].map { |m| m['email'] }).to eq(['members.invited@demo.local'])
    end

    it 'rejects agents and supervisors' do
      agent_headers = provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      get '/api/omni/v1/members', headers: agent_headers
      expect(response).to have_http_status(:forbidden)

      sup_headers = provision!('supervisor', sub: 'sub-members-sup', email: 'members.sup@demo.local')
      get '/api/omni/v1/members', headers: sup_headers
      expect(response).to have_http_status(:forbidden)
    end

    it 'rejects an admin membership capped by a lower Keycloak role (ceiling)' do
      admin_headers
      capped = headers_for(token_for('agent', sub: 'sub-members-admin', email: 'members.admin@demo.local'))
      get '/api/omni/v1/members', headers: capped
      expect(response).to have_http_status(:forbidden)
      expect(membership_for('members.admin@demo.local').role).to eq('admin')
    end

    it 'does not list removed members' do
      invite!(email: 'members.gone@demo.local')
      user_id = User.find_by!(email: 'members.gone@demo.local').id
      delete "/api/omni/v1/members/#{user_id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      get '/api/omni/v1/members', headers: admin_headers
      expect(response.parsed_body['members'].map { |m| m['email'] }).not_to include('members.gone@demo.local')
    end
  end

  describe 'POST /members (invite)' do
    it 'creates the member with name, email and role, linked to the workspace, and audits it' do
      invite!(email: 'members.new@demo.local', name: 'New Demo', role: 'supervisor')

      expect(response).to have_http_status(:created)
      member = response.parsed_body['member']
      expect(member).to include('name' => 'New Demo', 'email' => 'members.new@demo.local', 'role' => 'supervisor')
      membership = membership_for('members.new@demo.local')
      expect(membership.role).to eq('supervisor')
      expect(membership.removed_at).to be_nil
      expect(AccountUser.find_by!(account: workspace, user_id: member['user_id']).role).to eq('agent')
      audit = Omni::AuditLog.where(action: 'member.invited').last
      expect(audit).to be_present
      expect(audit.account_id).to eq(workspace.id)
      expect(audit.metadata).to include('email' => 'members.new@demo.local', 'role' => 'supervisor')
    end

    it 'maps an invited admin to a Chatwoot administrator' do
      invite!(email: 'members.newadmin@demo.local', role: 'admin')
      expect(response).to have_http_status(:created)
      user = User.find_by!(email: 'members.newadmin@demo.local')
      expect(AccountUser.find_by!(account: workspace, user: user).role).to eq('administrator')
    end

    it 'adds an existing product user to the workspace without duplicating or renaming them' do
      existing = User.create!(email: 'members.existing@demo.local', name: 'Existing Demo',
                              password: 'Password1!demo', confirmed_at: Time.current)

      invite!(email: 'MEMBERS.EXISTING@demo.local', name: 'Other Name', role: 'agent')

      expect(response).to have_http_status(:created)
      # The 201 returns the name the Admin typed, never the stored name.
      expect(response.parsed_body['member']['name']).to eq('Other Name')
      expect(User.where(email: 'members.existing@demo.local').count).to eq(1)
      expect(existing.reload.name).to eq('Existing Demo')
      expect(membership_for('members.existing@demo.local').role).to eq('agent')
    end

    it 'rejects inviting an active member with the reference wording' do
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      invite!(email: 'members.agent@demo.local')
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to eq('Email already exists')
    end

    it 'rejects inviting yourself with the reference wording' do
      admin_headers
      invite!(email: 'members.admin@demo.local')
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to eq('You cannot invite yourself')
    end

    it 'rejects blank fields, an invalid email and an unknown role' do
      post '/api/omni/v1/members', params: { name: '', email: '', role: '' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to eq('Fill all fields')

      invite!(email: 'not-an-email')
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to eq('Please enter a valid email address')

      invite!(email: 'members.role@demo.local', role: 'owner')
      expect(response).to have_http_status(:unprocessable_entity)
      expect(User.find_by(email: 'members.role@demo.local')).to be_nil
    end

    it 'rejects an email without a dot after the @ (same rule as the frontend)' do
      invite!(email: 'members.new@localhost')
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to eq('Please enter a valid email address')
      expect(User.find_by(email: 'members.new@localhost')).to be_nil
    end

    it 'answers 422 Email already exists when a concurrent invite wins the unique index' do
      admin_headers # sign-in provisioning goes through UserProvisioner too, so sign in before stubbing it
      %w[index_users_on_uid_and_provider idx_omni_ws_memberships_account_user].each do |index|
        allow(Omni::UserProvisioner).to receive(:find_or_create!).and_raise(
          ActiveRecord::RecordNotUnique, %(PG::UniqueViolation: ERROR:  duplicate key value violates unique constraint "#{index}")
        )

        invite!(email: 'members.race@demo.local')

        expect(response).to have_http_status(:unprocessable_entity)
        expect(response.parsed_body['message']).to eq('Email already exists')
      end
    end

    it 'does not hide a unique violation of any other constraint behind Email already exists' do
      admin_headers
      allow(Omni::UserProvisioner).to receive(:find_or_create!).and_raise(
        ActiveRecord::RecordNotUnique,
        'PG::UniqueViolation: ERROR:  duplicate key value violates unique constraint "index_account_users_on_account_id_and_user_id"'
      )

      invite!(email: 'members.race@demo.local')

      expect(response).to have_http_status(:internal_server_error)
      expect(response.content_type).not_to include('application/json')
      expect(response.body).not_to include('"message":"Email already exists"')
    end

    it 'rejects non-admins' do
      agent_headers = provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      invite!(email: 'members.nope@demo.local', headers: agent_headers)
      expect(response).to have_http_status(:forbidden)
      expect(User.find_by(email: 'members.nope@demo.local')).to be_nil
    end

    it 'reactivates a removed member with the invited role' do
      invite!(email: 'members.back@demo.local', role: 'agent')
      user_id = User.find_by!(email: 'members.back@demo.local').id
      membership_id = membership_for('members.back@demo.local').id
      delete "/api/omni/v1/members/#{user_id}", headers: admin_headers
      expect(response).to have_http_status(:ok)
      # Removal must not strand the notification setting: AccountUser's
      # after_create_commit recreates it on re-invite and the unique
      # account_id+user_id index would otherwise blow up the invite.
      expect(NotificationSetting.where(account: workspace, user_id: user_id)).not_to exist

      invite!(email: 'members.back@demo.local', role: 'supervisor')
      expect(response).to have_http_status(:created)
      membership = membership_for('members.back@demo.local')
      expect(membership.id).to eq(membership_id)
      expect(membership.role).to eq('supervisor')
      expect(membership.removed_at).to be_nil
      expect(AccountUser.where(account: workspace, user_id: user_id)).to exist
    end
  end

  describe 'PATCH /members/:user_id (change role)' do
    it 'changes the role, syncs the Chatwoot account role, audits, and applies at the next request' do
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      sup_token_headers = headers_for(token_for('supervisor', sub: 'sub-members-agent', email: 'members.agent@demo.local'))
      get '/api/omni/v1/me', headers: sup_token_headers
      expect(response.parsed_body['role']).to eq('agent')

      patch "/api/omni/v1/members/#{agent_user.id}", params: { role: 'supervisor' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['member']).to include('role' => 'supervisor')
      expect(membership_for('members.agent@demo.local').role).to eq('supervisor')
      audit = Omni::AuditLog.where(action: 'member.role_changed').last
      expect(audit.metadata).to include('old_role' => 'agent', 'new_role' => 'supervisor')

      get '/api/omni/v1/me', headers: sup_token_headers
      expect(response.parsed_body['role']).to eq('supervisor')

      patch "/api/omni/v1/members/#{agent_user.id}", params: { role: 'admin' }, headers: admin_headers, as: :json
      expect(AccountUser.find_by!(account: workspace, user: agent_user).role).to eq('administrator')
      patch "/api/omni/v1/members/#{agent_user.id}", params: { role: 'agent' }, headers: admin_headers, as: :json
      expect(AccountUser.find_by!(account: workspace, user: agent_user).role).to eq('agent')
    end

    it 'rejects changing your own role' do
      admin_headers
      admin_user = User.find_by!(email: 'members.admin@demo.local')
      patch "/api/omni/v1/members/#{admin_user.id}", params: { role: 'agent' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to eq('You cannot change your own role')
      expect(membership_for('members.admin@demo.local').role).to eq('admin')
    end

    it 'never demotes the last Admin (the self guard fires first for the only Admin)' do
      admin_headers
      invite!(email: 'members.second@demo.local', role: 'admin')
      second = User.find_by!(email: 'members.second@demo.local')
      patch "/api/omni/v1/members/#{second.id}", params: { role: 'agent' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:ok)

      admin_user = User.find_by!(email: 'members.admin@demo.local')
      patch "/api/omni/v1/members/#{admin_user.id}", params: { role: 'agent' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      expect(Omni::WorkspaceMembership.active.where(account_id: workspace.id, role: 'admin').count).to eq(1)
    end

    it 'rejects an unknown role and non-admins' do
      invite!(email: 'members.target@demo.local')
      target = User.find_by!(email: 'members.target@demo.local')
      patch "/api/omni/v1/members/#{target.id}", params: { role: 'owner' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      expect(membership_for('members.target@demo.local').role).to eq('agent')

      agent_headers = provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      patch "/api/omni/v1/members/#{target.id}", params: { role: 'admin' }, headers: agent_headers, as: :json
      expect(response).to have_http_status(:forbidden)
    end

    it 'answers 404 for a real member of another workspace and leaves that workspace unchanged' do
      other = Account.create!(name: 'Acme Members Other Demo')
      other_member = User.create!(email: 'members.other@demo.local', name: 'Other Demo',
                                  password: 'Password1!demo', confirmed_at: Time.current)
      Omni::WorkspaceMembership.create!(account: other, user: other_member, role: 'supervisor')
      AccountUser.create!(account: other, user: other_member, role: :agent)

      patch "/api/omni/v1/members/#{other_member.id}", params: { role: 'admin' }, headers: admin_headers, as: :json

      expect(response).to have_http_status(:not_found)
      membership = Omni::WorkspaceMembership.find_by!(account_id: other.id, user_id: other_member.id)
      expect(membership.role).to eq('supervisor')
      expect(membership.removed_at).to be_nil
    end
  end

  describe 'last-Admin guard (direct)' do
    # The guard itself, tested directly: through the API the self guard fires
    # first for the only Admin, so this is the example that fails if the
    # last-Admin guard is deleted or broken.
    it 'is true only for the single active Admin of a workspace' do
      admin_headers
      only_admin = membership_for('members.admin@demo.local')
      expect(Omni::WorkspaceMembership.last_admin?(only_admin)).to be(true)

      invite!(email: 'members.second@demo.local', role: 'admin')
      second_admin = membership_for('members.second@demo.local')
      expect(Omni::WorkspaceMembership.last_admin?(only_admin)).to be(false)
      expect(Omni::WorkspaceMembership.last_admin?(second_admin)).to be(false)

      invite!(email: 'members.agent@demo.local', role: 'agent')
      expect(Omni::WorkspaceMembership.last_admin?(membership_for('members.agent@demo.local'))).to be(false)
    end
  end

  describe 'DELETE /members/:user_id (remove)' do
    it 'marks the membership removed, deletes the Chatwoot account user and audits it' do
      invite!(email: 'members.gone@demo.local', role: 'supervisor')
      user = User.find_by!(email: 'members.gone@demo.local')

      delete "/api/omni/v1/members/#{user.id}", headers: admin_headers

      expect(response).to have_http_status(:ok)
      membership = membership_for('members.gone@demo.local')
      expect(membership.removed_at).to be_present
      expect(membership.removed_by_id).to eq(User.find_by!(email: 'members.admin@demo.local').id)
      expect(AccountUser.where(account: workspace, user: user)).not_to exist
      audit = Omni::AuditLog.where(action: 'member.removed').last
      expect(audit.metadata).to include('email' => 'members.gone@demo.local', 'role' => 'supervisor')
    end

    it 'rejects removing yourself' do
      admin_headers
      admin_user = User.find_by!(email: 'members.admin@demo.local')
      delete "/api/omni/v1/members/#{admin_user.id}", headers: admin_headers
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to eq('You cannot remove yourself')
      expect(membership_for('members.admin@demo.local').removed_at).to be_nil
    end

    it 'never removes the last Admin (the self guard fires first for the only Admin)' do
      admin_headers
      invite!(email: 'members.second@demo.local', role: 'admin')
      second = User.find_by!(email: 'members.second@demo.local')
      delete "/api/omni/v1/members/#{second.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      admin_user = User.find_by!(email: 'members.admin@demo.local')
      delete "/api/omni/v1/members/#{admin_user.id}", headers: admin_headers
      expect(response).to have_http_status(:unprocessable_entity)
      expect(Omni::WorkspaceMembership.active.where(account_id: workspace.id, role: 'admin').count).to eq(1)
    end

    it 'answers 404 for a real member of another workspace and leaves that workspace unchanged' do
      other = Account.create!(name: 'Acme Members Other Demo')
      other_member = User.create!(email: 'members.other@demo.local', name: 'Other Demo',
                                  password: 'Password1!demo', confirmed_at: Time.current)
      Omni::WorkspaceMembership.create!(account: other, user: other_member, role: 'agent')
      AccountUser.create!(account: other, user: other_member, role: :agent)

      delete "/api/omni/v1/members/#{other_member.id}", headers: admin_headers

      expect(response).to have_http_status(:not_found)
      membership = Omni::WorkspaceMembership.find_by!(account_id: other.id, user_id: other_member.id)
      expect(membership.removed_at).to be_nil
      expect(AccountUser.where(account: other, user: other_member)).to exist
    end

    it 'rejects non-admins' do
      invite!(email: 'members.target@demo.local')
      target = User.find_by!(email: 'members.target@demo.local')
      agent_headers = provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      delete "/api/omni/v1/members/#{target.id}", headers: agent_headers
      expect(response).to have_http_status(:forbidden)
      expect(membership_for('members.target@demo.local').removed_at).to be_nil
    end

    it 'requeues the open routed conversation of a removed Ready agent and never reassigns it to them' do
      channel_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Members Removal Webchat', tag: 'members_removal_web' }
      )
      agent_headers = provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local', name: 'Agent Demo')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      workgroup = Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: 'Members Removal WG', priority: 1, inbox_ids: [channel_cfg.inbox_id], member_ids: [agent_user.id] }
      )
      Omni::AgentStateService.new(account: workspace).transition!(user: agent_user, state: 'ready')

      contact = Contact.create!(account: workspace, name: 'Removal Customer')
      contact_inbox = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
      conversation = Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact,
                                          contact_inbox: contact_inbox)
      expect(conversation.reload.assignee_id).to eq(agent_user.id)
      expect(Omni::QueueEntry.find_by!(conversation_id: conversation.id).status).to eq('assigned')

      delete "/api/omni/v1/members/#{agent_user.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      expect(conversation.reload.assignee_id).to be_nil
      active_entry = Omni::QueueEntry.for_account(workspace.id).where(conversation_id: conversation.id).active.first
      expect(active_entry).to be_present
      expect(active_entry.status).to eq('queued')
      expect(active_entry.assigned_user_id).to be_nil
      expect(Omni::WorkgroupMember.where(workgroup_id: workgroup.id, user_id: agent_user.id)).not_to exist
      expect(Omni::AgentState.find_by!(account_id: workspace.id, user_id: agent_user.id).state).to eq('offline')

      # Draining the queue afterwards must never hand it back to the removed agent.
      Omni::RoutingEngine.new(account: workspace).drain_workgroup!(workgroup)
      expect(conversation.reload.assignee_id).to be_nil
      expect(active_entry.reload.status).to eq('queued')
      expect(agent_headers).to be_present
    end

    it 'routes the requeued conversation to another Ready member once the removal commits' do
      channel_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Members Reroute Webchat', tag: 'members_reroute_web' }
      )
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local', name: 'Agent Demo')
      provision!('agent', sub: 'sub-members-agent2', email: 'members.agent2@demo.local', name: 'Second Agent Demo')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      second_user = User.find_by!(email: 'members.agent2@demo.local')
      Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: 'Members Reroute WG', priority: 1, inbox_ids: [channel_cfg.inbox_id],
                 member_ids: [agent_user.id, second_user.id] }
      )
      states = Omni::AgentStateService.new(account: workspace)
      states.transition!(user: agent_user, state: 'ready')

      contact = Contact.create!(account: workspace, name: 'Reroute Customer')
      contact_inbox = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
      conversation = Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact,
                                          contact_inbox: contact_inbox)
      expect(conversation.reload.assignee_id).to eq(agent_user.id)
      states.transition!(user: second_user, state: 'ready')

      delete "/api/omni/v1/members/#{agent_user.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      expect(conversation.reload.assignee_id).to eq(second_user.id)
      entry = Omni::QueueEntry.for_account(workspace.id).where(conversation_id: conversation.id).active.first
      expect(entry.assigned_user_id).to eq(second_user.id)
    end

    it "removes the member from this workspace's inboxes and teams only" do
      own_inbox = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Members Own Webchat', tag: 'members_own_web' }
      ).inbox
      other = Account.create!(name: 'Acme Members Elsewhere Demo')
      other_inbox = Omni::ChannelProvisioner.new(account: other).create!(
        kind: 'webchat', attrs: { name: 'Members Elsewhere Webchat', tag: 'members_elsewhere_web' }
      ).inbox
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      Omni::WorkspaceMembership.create!(account: other, user: agent_user, role: 'agent')
      AccountUser.create!(account: other, user: agent_user, role: :agent)
      own_team = Team.create!(account: workspace, name: 'members own team')
      other_team = Team.create!(account: other, name: 'members elsewhere team')
      InboxMember.find_or_create_by!(inbox: own_inbox, user: agent_user)
      InboxMember.find_or_create_by!(inbox: other_inbox, user: agent_user)
      TeamMember.create!(team: own_team, user: agent_user)
      TeamMember.create!(team: other_team, user: agent_user)

      delete "/api/omni/v1/members/#{agent_user.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      expect(InboxMember.where(inbox: own_inbox, user: agent_user)).not_to exist
      expect(TeamMember.where(team: own_team, user: agent_user)).not_to exist
      expect(InboxMember.where(inbox: other_inbox, user: agent_user)).to exist
      expect(TeamMember.where(team: other_team, user: agent_user)).to exist
    end

    it 'unassigns a manually assigned open email conversation that no queue takes back' do
      mail_inbox = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'email', attrs: { name: 'Members Mail', tag: 'members_mail', email: 'members.desk@demo.local' }
      ).inbox
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      InboxMember.find_or_create_by!(inbox: mail_inbox, user: agent_user)
      contact = Contact.create!(account: workspace, name: 'Mail Customer', email: 'mail.customer@demo.local')
      contact_inbox = ContactInbox.create!(contact: contact, inbox: mail_inbox, source_id: 'mail.customer@demo.local')
      conversation = Conversation.create!(account: workspace, inbox: mail_inbox, contact: contact,
                                          contact_inbox: contact_inbox, assignee: agent_user)
      expect(conversation.reload.assignee_id).to eq(agent_user.id)

      delete "/api/omni/v1/members/#{agent_user.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      expect(conversation.reload.assignee_id).to be_nil
      expect(conversation.status).to eq('open')
    end

    it "closes the removed member's realtime streams for this workspace" do
      provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      allow(ActionCable.server).to receive(:broadcast).and_call_original

      delete "/api/omni/v1/members/#{agent_user.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      expect(ActionCable.server).to have_received(:broadcast)
        .with(RoomChannel.account_user_stream(workspace.id, agent_user.id), { event: 'account_user.removed' })
    end

    it 'does not let a removed admin be chosen as a transfer target' do
      channel_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Members Transfer Webchat', tag: 'members_transfer_web' }
      )
      invite!(email: 'members.exadmin@demo.local', name: 'Ex Admin Demo', role: 'admin')
      ex_admin = User.find_by!(email: 'members.exadmin@demo.local')
      delete "/api/omni/v1/members/#{ex_admin.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)
      # A leftover non-administrator AccountUser must not revive the removed
      # admin membership's inbox-access bypass.
      AccountUser.create!(account: workspace, user: ex_admin, role: :agent)

      contact = Contact.create!(account: workspace, name: 'Transfer Customer')
      contact_inbox = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
      conversation = Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact,
                                          contact_inbox: contact_inbox)
      admin_user = User.find_by!(email: 'members.admin@demo.local')

      expect do
        Omni::InboxTransferService.new(account: workspace, user: admin_user)
                                  .transfer!(conversation, target_type: 'agent', target_id: ex_admin.id)
      end.to raise_error(Omni::InboxActionService::ValidationError, /does not have access/)
      expect(conversation.reload.assignee_id).to be_nil
    end
  end

  describe 'sign-in after invite and after removal' do
    it 'links a verified Keycloak sign-in to the invited member and keeps the invited role' do
      invite!(email: 'members.invited@demo.local', name: 'Invited Demo', role: 'supervisor')
      invited_user = User.find_by!(email: 'members.invited@demo.local')

      # Token role is lower: the ceiling caps the effective role, the membership keeps supervisor.
      agent_headers = headers_for(token_for('agent', sub: 'sub-invited', email: 'members.invited@demo.local',
                                                     name: 'Invited Demo'))
      get '/api/omni/v1/me', headers: agent_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['role']).to eq('agent')
      expect(membership_for('members.invited@demo.local').role).to eq('supervisor')
      expect(Omni::OidcIdentity.find_by!(subject: 'sub-invited').user_id).to eq(invited_user.id)
      expect(User.where(email: 'members.invited@demo.local').count).to eq(1)

      # Token role higher than the membership never raises the workspace role.
      admin_token_headers = headers_for(token_for('admin', sub: 'sub-invited', email: 'members.invited@demo.local',
                                                           name: 'Invited Demo'))
      get '/api/omni/v1/me', headers: admin_token_headers
      expect(response.parsed_body['role']).to eq('supervisor')
      expect(membership_for('members.invited@demo.local').role).to eq('supervisor')
    end

    it 'does not link an unverified-email sign-in to the invited member' do
      invite!(email: 'members.invited@demo.local', name: 'Invited Demo', role: 'supervisor')
      invited_user = User.find_by!(email: 'members.invited@demo.local')

      unverified = headers_for(token_for('admin', sub: 'sub-unverified', email: 'members.invited@demo.local',
                                                  name: 'Invited Demo', email_verified: false))
      get '/api/omni/v1/me', headers: unverified

      expect(response).to have_http_status(:forbidden)
      expect(Omni::OidcIdentity.where(user_id: invited_user.id)).not_to exist
      expect(Omni::OidcIdentity.find_by(subject: 'sub-unverified')).to be_nil
      expect(membership_for('members.invited@demo.local').role).to eq('supervisor')
      expect(User.where(email: 'members.invited@demo.local').count).to eq(1)
    end

    it 'keeps a removed member out when they sign in again, even into the default workspace' do
      agent_headers = provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      delete "/api/omni/v1/members/#{agent_user.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      get '/api/omni/v1/me', headers: agent_headers
      expect(response).to have_http_status(:forbidden)
      membership = membership_for('members.agent@demo.local')
      expect(membership.removed_at).to be_present
      expect(AccountUser.where(account: workspace, user: agent_user)).not_to exist

      # Without a workspace header the default-workspace fallback must not re-add them either.
      token = token_for('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      get '/api/omni/v1/me', headers: { 'Authorization' => "Bearer #{token}" }
      expect(response).to have_http_status(:forbidden)
      expect(membership_for('members.agent@demo.local').removed_at).to be_present
      expect(AccountUser.where(account: workspace, user: agent_user)).not_to exist
    end

    it 'never falls back to the default workspace for a user removed from a different workspace' do
      other = Account.create!(name: 'Acme Removed Elsewhere Demo')
      removed_user = User.create!(email: 'members.removed@demo.local', name: 'Removed Demo',
                                  password: 'Password1!demo', confirmed_at: Time.current)
      Omni::WorkspaceMembership.create!(account: other, user: removed_user, role: 'agent', removed_at: Time.current)

      # The default workspace (ENV in the around block) is `workspace`, which
      # is NOT the workspace this user was removed from.
      token = token_for('agent', sub: 'sub-members-removed', email: 'members.removed@demo.local', name: 'Removed Demo')
      get '/api/omni/v1/me', headers: { 'Authorization' => "Bearer #{token}" }

      expect(response).to have_http_status(:forbidden)
      expect(Omni::WorkspaceMembership.where(account_id: workspace.id, user_id: removed_user.id)).not_to exist
      expect(AccountUser.where(account: workspace, user: removed_user)).not_to exist
    end

    it 'keeps a removed member out of that workspace while other workspaces still work' do
      other = Account.create!(name: 'Acme Other Demo')
      agent_headers = provision!('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      agent_user = User.find_by!(email: 'members.agent@demo.local')
      Omni::WorkspaceMembership.create!(account: other, user: agent_user, role: 'agent')
      AccountUser.create!(account: other, user: agent_user, role: :agent)

      delete "/api/omni/v1/members/#{agent_user.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)

      get '/api/omni/v1/me', headers: agent_headers
      expect(response).to have_http_status(:forbidden)

      token = token_for('agent', sub: 'sub-members-agent', email: 'members.agent@demo.local')
      get '/api/omni/v1/me', headers: { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => other.id.to_s }
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['active_workspace']['id']).to eq(other.id)
      expect(response.parsed_body['workspaces'].map { |w| w['id'] }).to eq([other.id])
    end
  end
end
