# frozen_string_literal: true

require_relative '../../omni_licence_helper'

RSpec.describe Omni::AcceptanceCompany do
  include_context 'with invitations'

  before do
    stub_keycloak_create(described_class::EMAIL, id: 'kc-check')
    allow(Omni::HealthAggregator).to receive(:new).and_return(instance_double(Omni::HealthAggregator, call: { services: [] }))
  end

  def keycloak_has_it!
    stub_keycloak_account(described_class::EMAIL, id: 'kc-check')
    stub_request(:delete, "#{keycloak_users_url}/kc-check").to_return(status: 204)
  end

  it 'makes a company with one Admin who can sign in, and removes both without a trace of a customer' do
    before = [Account.count, User.count]
    given = described_class.new.open!
    company = Account.find(given[:company])
    expect(given).to include(email: described_class::EMAIL, services: [])
    expect(a_request(:post, keycloak_users_url).with { |sent| sent.body.include?(given[:password]) }).to have_been_made.once
    expect(Omni::WorkspaceMembership.where(account_id: company.id).sole).to have_attributes(role: 'admin')

    channel = Omni::ChannelProvisioner.new(account: company).create!(kind: 'webchat', attrs: { name: 'Check', tag: 'check' })
    contact = company.contacts.create!(name: 'Check visitor')
    link = ContactInbox.create!(contact: contact, inbox: channel.inbox, source_id: SecureRandom.uuid)
    talk = Conversation.create!(account: company, inbox: channel.inbox, contact: contact, contact_inbox: link)
    Message.create!(account: company, inbox: channel.inbox, conversation: talk, message_type: :incoming, content: 'hi', sender: contact)

    keycloak_has_it!
    perform_enqueued_jobs { described_class.new.close! }
    expect(a_request(:delete, "#{keycloak_users_url}/kc-check")).to have_been_made
    expect([Account.count, User.count]).to eq(before)
    expect([Conversation, Contact, Message, Inbox].map { |model| model.where(account_id: company.id).count }).to all(eq(0))
    expect(Omni::ChannelConfig.where(account_id: company.id)).to be_empty
  end

  it 'clears what a check that was cut off left behind' do
    first = described_class.new.open![:company]
    keycloak_has_it!
    described_class.new.send(:sweep)
    expect(Account.exists?(first)).to be(false)
  end

  it 'never removes a company that a person is in, or one without the mark' do
    named = Account.create!(name: described_class::NAME)
    marked = Account.create!(name: 'Real Company Demo', internal_attributes: { described_class::MARK => true })
    member!('real@demo.local', 'admin', account: marked)
    keycloak_has_it!
    expect { described_class.new.close! }.to raise_error(described_class::Refused, /has people in it/)
    expect(Account.where(id: [named.id, marked.id]).count).to eq(2)
  end

  # Ctrl-C ends the script, but not the command that still runs in the container.
  it 'makes no sign-in for a check that has ended already' do
    stub_no_keycloak_account(described_class::EMAIL)
    described_class.new(check: 'a1').close!
    expect { described_class.new(check: 'a1').open! }.to raise_error(described_class::Refused, /has ended/)
    expect(a_request(:post, keycloak_users_url)).not_to have_been_made
    expect(described_class.new(check: 'b2').open!).to include(:password)
  end

  it 'waits for the other of open and close' do
    stub_const("#{described_class}::WAIT", 0.2)
    stub_no_keycloak_account(described_class::EMAIL)
    other = PG.connect(ActiveRecord::Base.connection.raw_connection.conninfo_hash.compact)
    other.exec("SELECT pg_advisory_lock(hashtextextended('#{described_class::LOCK}', 0))")
    expect { described_class.new.open! }.to raise_error(described_class::Refused, /still at work/)
    expect { described_class.new.close! }.to raise_error(described_class::Refused, /still at work/)
    other.close
    expect { described_class.new.close! }.not_to raise_error
  end

  it 'leaves nothing behind when Keycloak refuses' do
    stub_request(:post, keycloak_users_url).to_return(status: 500)
    before = Account.count
    expect { described_class.new.open! }.to raise_error(described_class::Refused, /Keycloak answered 500/)
    expect(Account.count).to eq(before)
  end

  it 'says which setting is missing' do
    ENV['OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET'] = ''
    expect { described_class.new.open! }.to raise_error(described_class::Refused, /OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET/)
  end

  context 'with a licence' do
    include_context 'with a licence key'

    it 'takes no place that the licence does not have' do
      licence!(companies: 1)
      expect { described_class.new.open! }.to raise_error(described_class::Refused, /maximum number of Workspaces/)
    end
  end
end
