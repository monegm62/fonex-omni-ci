# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# wayfinder #28: deleting a contact tells omni-ai to forget its conversations.
RSpec.describe Omni::AiForgetJob do
  let!(:workspace) { Account.create!(name: 'Acme Forget') }
  let!(:inbox) { Inbox.create!(account: workspace, channel: Channel::Api.create!(account: workspace), name: 'Forget API') }
  let(:contact) { Contact.create!(account: workspace, name: 'Sara Fake') }
  let!(:conversation) do
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: 'forget-spec-secret', OMNI_AI_URL: 'http://omni-ai.test') { example.run }
  end

  it 'is queued when a contact is deleted, and calls omni-ai' do
    stub = stub_request(:post, 'http://omni-ai.test/v1/runtime/forget').to_return(status: 204)

    expect { contact.destroy! }.to have_enqueued_job(described_class).with(workspace.id, [conversation.id], [])
    described_class.perform_now(workspace.id, [conversation.id], [])

    expect(stub).to have_been_requested
  end

  it 'names the voice notes of the deleted conversations' do
    message = conversation.messages.create!(account: workspace, inbox: inbox, sender: contact, message_type: :incoming)
    message.attachments.create!(account_id: workspace.id, file_type: :audio)

    expect { contact.destroy! }.to have_enqueued_job(described_class).with(workspace.id, [conversation.id], [message.id])
  end

  it 'does not fail the deletion when it cannot be queued, and is retried while omni-ai is down' do
    stub_request(:post, 'http://omni-ai.test/v1/runtime/forget').to_return(status: 503)
    expect { described_class.perform_now(workspace.id, [conversation.id], []) }.to have_enqueued_job(described_class)

    allow(described_class).to receive(:perform_later).and_raise(Redis::CannotConnectError)
    expect { contact.destroy! }.not_to raise_error
    expect(Contact.exists?(contact.id)).to be(false)
  end
end
