# frozen_string_literal: true

require_relative '../../../omni_privacy_helper'

# Erase of a staff user: access and account go, the work stays under a pseudonym.
RSpec.describe Omni::Privacy::UserEraser do
  include_context 'with privacy requests'

  let!(:membership) { member!('sara.agent@example.test', 'agent', name: 'Sara Agent') }
  let(:user) { membership.user }
  let(:contact) { new_contact }
  let(:conversation) { conversation_for(contact, status: :open, assignee: user) }
  let(:account_url) { "#{keycloak_users_url}/kc-sara" }

  before do
    Omni::OidcIdentity.create!(user: user, issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: 'kc-sara', omni_role: 'agent',
                               last_synced_at: Time.current)
    stub_request(:delete, account_url).to_return(status: 204)
  end

  def fill_everything
    say(conversation, 'Hello, I will help you', message_type: :outgoing, sender: user)
    say(conversation, "[@Sara Agent](mention://user/#{user.id}/Sara%20Agent) please look", message_type: :outgoing, sender: admin,
                                                                                           private: true)
    say(conversation, 'Assigned to Sara Agent by Admin Demo', message_type: :activity, sender: nil)
    record = ->(**attrs) { Omni::ConversationEvent.record!(account: workspace, conversation: conversation, **attrs) }
    record.call(event_type: 'snoozed', summary: 'Sara Agent snoozed until tomorrow', actor: user)
    record.call(event_type: 'transferred_agent', summary: 'Admin Demo transferred to Sara Agent', actor: admin,
                metadata: { 'to_user_id' => user.id })
    fill_account
  end

  def fill_account
    user.update!(message_signature: 'Sara Agent, sales', custom_attributes: { 'phone' => '+15550100077' })
    user.avatar.attach(io: Rails.root.join('spec/assets/avatar.png').open, filename: 'sara.png', content_type: 'image/png')
    UserSession.create!(user: user, client_id: 'c-1', ip_address: '203.0.113.9', browser_name: 'Sara Browser')
    NotificationSubscription.create!(user: user, subscription_type: 'browser_push', identifier: 'sara-phone',
                                     subscription_attributes: { endpoint: 'https://fcm.googleapis.com/sara', p256dh: 'k', auth: 'a' })
    Omni::Invitation.create!(account: workspace, email: user.email, full_name: 'Sara Agent', role: 'agent', state: 'accepted',
                             delivery: 'link', token_digest: 'x', expires_at: 1.day.from_now, last_sent_at: Time.current,
                             accepted_user_id: user.id)
    { 'Sara private' => false, 'Team macro' => true }.each do |name, shared|
      Omni::Macro.create!(account_id: workspace.id, name: name, created_by_id: user.id, shared: shared, actions: [{ type: 'resolve' }])
    end
  end

  it 'leaves the name, the address and the sign-in nowhere, and keeps the work' do
    fill_everything
    avatar = user.avatar.blob
    messages = conversation.messages.count

    expect(erase!('user', user).status).to eq('completed')

    # The audit log is never changed; everything else is clean.
    expect(places_with('sara', '5550100077', '203.0.113.9', except: ['omni.audit_logs'])).to be_empty
    expect(user.reload).to have_attributes(name: "Former user ##{user.id}", email: "former-user-#{user.id}@erased.invalid")
    expect(conversation.messages.count).to eq(messages)
    expect(conversation.messages.where(sender: user).pluck(:content)).to eq(['Hello, I will help you'])
    expect(conversation.messages.find_by(private: true).content).to eq("[@Former user ##{user.id}](mention://user/#{user.id}/) please look")
    expect(Omni::ConversationEvent.order(:id).pluck(:summary)).to include("Former user ##{user.id} snoozed until tomorrow",
                                                                          "Admin Demo transferred to Former user ##{user.id}")
    expect(on_disk?(avatar)).to be(false)
    expect(Omni::Macro.pluck(:name)).to eq(['Team macro'])
    expect(a_request(:delete, account_url)).to have_been_made.at_least_once
  end

  it 'takes the access away first, gives the conversations back and keeps the membership as a mark' do
    conversation

    erase!('user', user)

    expect(membership.reload).to be_removed
    expect(AccountUser.where(user_id: user.id)).to be_empty
    expect(Omni::OidcIdentity.where(user_id: user.id)).to be_empty
    expect(conversation.reload.assignee_id).to be_nil
    expect(conversation).to be_open
    expect(contact.reload.name).to eq('Mona Demo')
  end

  it 'does not let an old token bring the person back, also where a sign-in makes an account' do
    old = { issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: 'kc-sara', email: 'sara.agent@example.test',
            email_verified: true, name: 'Sara Agent', role: 'agent' }
    erase!('user', user)
    mapper = Omni::IdentityMapper.new(jit_provision: true, default_workspace_id: workspace.id)

    expect { expect { mapper.resolve!(old) }.to raise_error(Omni::IdentityMapper::MappingError, /erased/) }.not_to change(User, :count)
    expect(mapper.resolve!(old.merge(subject: 'kc-new', email: 'new.person@example.test')).first).to be_persisted
  end

  it 'waits while Keycloak is down, and takes an account that is already gone as deleted' do
    stub_request(:delete, account_url).to_return(status: 503)
    request = erase!('user', user)
    expect(request).to have_attributes(status: 'waiting', failures: { 'keycloak' => 'unreachable' })
    expect(user.reload.name).to eq("Former user ##{user.id}")

    stub_request(:delete, account_url).to_return(status: 404)
    expect(run_all(request).status).to eq('completed')
  end

  it 'does not read a wrong Keycloak address as "already gone"' do
    stub_request(:post, %r{openid-connect/token}).to_return(status: 404)
    stub_request(:delete, account_url).to_return(status: 404)

    expect(erase!('user', user).failures).to eq('keycloak' => 'unreachable')
  end

  describe 'who may not be erased' do
    def refusal(person = user, actor: admin)
      subject = person('user', person)
      Omni::Privacy::Requests.new(account: workspace, actor: actor).create!(subject, kind: 'erase', confirm_name: subject.label)
      nil
    rescue Omni::Privacy::Refused => e
      e.code
    end

    def person(type, record)
      Omni::Privacy::Subject.find!(workspace, type, record.id)
    end

    it 'refuses oneself, the last Admin and the installation owner, each with a row in the audit log' do
      second = member!('second.admin@example.test', 'admin', name: 'Second Admin').user
      expect(refusal(admin)).to eq('cannot_erase_self')
      Omni::Installation.current.update!(owner_user_id: user.id)
      expect(refusal(user)).to eq('installation_owner')
      Omni::WorkspaceMembership.find_by!(user_id: admin.id).update!(role: 'agent')
      expect(refusal(second, actor: user)).to eq('last_admin')

      expect(Omni::AuditLog.where(action: 'privacy.refused').order(:id).pluck(Arel.sql("metadata ->> 'reason'")))
        .to eq(%w[cannot_erase_self installation_owner last_admin])
      expect(Omni::PrivacyRequest.count).to eq(0)
    end

    it 'asks again at the moment of the erase: a person who became the last Admin meanwhile stays' do
      second = member!('second.admin@example.test', 'admin', name: 'Second Admin').user
      subject = person('user', second)
      request = service.create!(subject, kind: 'erase', confirm_name: subject.label)
      Omni::WorkspaceMembership.find_by!(user_id: admin.id).update!(role: 'agent')

      expect(run_all(request)).to have_attributes(status: 'failed', failures: { 'omni-core' => 'last_admin' })
      expect(second.reload.name).to eq('Second Admin')
      expect(Omni::WorkspaceMembership.active.exists?(user_id: second.id)).to be(true)
    end

    it 'leaves a person of another company to that company: only the installation owner may, when they left it' do
      elsewhere = member!('sara.agent@example.test', 'agent', account: Account.create!(name: 'Second Demo'))
      expect(refusal).to eq('other_workspace')
      elsewhere.update!(removed_at: Time.current)
      expect(refusal).to eq('other_workspace')

      owner = member!('owner@example.test', 'admin', name: 'Owner Demo').user
      Omni::Installation.current.update!(owner_user_id: owner.id)
      # Still an account user there.
      expect(refusal(actor: owner)).to eq('other_workspace')
      AccountUser.where(user_id: user.id, account_id: elsewhere.account_id).delete_all
      expect(refusal(actor: owner)).to be_nil
    end
  end

  it 'does not rename a colleague of the same name' do
    twin = member!('sara.twin@example.test', 'agent', name: 'Sara Agent').user
    say(conversation, 'Assigned to Sara Agent by Admin Demo', message_type: :activity, sender: nil)
    event = Omni::ConversationEvent.record!(account: workspace, conversation: conversation, event_type: 'snoozed',
                                            summary: 'Sara Agent snoozed', actor: twin)

    erase!('user', user)

    expect(twin.reload.name).to eq('Sara Agent')
    expect(event.reload.summary).to eq('Sara Agent snoozed')
    expect(conversation.messages.activity.pluck(:content)).to include('Assigned to Sara Agent by Admin Demo')
  end
end
