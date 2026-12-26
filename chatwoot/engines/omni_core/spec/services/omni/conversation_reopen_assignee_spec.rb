# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A resolved conversation keeps its assignee; reopening must not hand it back to
# someone who may no longer own conversations. No routing rule: manual inboxes too.
RSpec.describe 'Reopening a resolved conversation' do
  let!(:account) { Account.create!(name: 'Acme Reopen Demo') }
  let!(:user) { create(:user, account: account, role: :agent) }
  let!(:inbox) { create(:inbox, account: account) }

  def membership!(**attrs)
    Omni::WorkspaceMembership.create!(account: account, user: user, role: 'agent', **attrs)
  end

  def reopened_assignee
    conversation = create(:conversation, account: account, inbox: inbox, assignee: user)
    conversation.update_columns(status: Conversation.statuses[:resolved])
    conversation.reload.update!(status: :open)
    conversation.reload.assignee_id
  end

  # These three fail without the update! before the early return in omni_route_reopened_conversation!.
  it 'clears a removed member' do
    membership!(removed_at: Time.current)

    expect(reopened_assignee).to be_nil
  end

  it 'clears a Collaborator' do
    membership!(role: 'collaborator')

    expect(reopened_assignee).to be_nil
  end

  it 'clears a token-capped member', :keycloak_ceiling do
    membership!
    Omni::OidcIdentity.create!(user: user, issuer: 'https://kc.demo.local', subject: 'reopen', omni_role: 'collaborator')

    expect(reopened_assignee).to be_nil
  end

  it 'keeps an active agent' do
    membership!

    expect(reopened_assignee).to eq(user.id)
  end

  # Fails if a missing membership counts as ineligible.
  it 'keeps an account user who has no membership' do
    expect(reopened_assignee).to eq(user.id)
  end
end
