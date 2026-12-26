# frozen_string_literal: true

require_relative '../../omni_licence_helper'

# Two requests at the same moment need real connections, so nothing here runs in a transaction.
RSpec.describe Omni::InstallationLicence, 'with two requests at once' do
  include_context 'with a licence key'

  self.use_transactional_tests = false

  let!(:companies) { Array.new(2) { |i| Account.create!(name: "Licence Race #{i} #{SecureRandom.hex(3)}") } }
  let!(:admins) { companies.map { |account| person!(account, 'admin') } }

  after do
    ids = companies.map(&:id)
    users = User.where('email LIKE ?', 'licence.race.%')
    # The audit log is append-only: its rows stay.
    [Omni::Invitation, Omni::ChannelConfig, Omni::WorkspaceMembership, Channel::WebWidget, Inbox, AccountUser, NotificationSetting]
      .each { |model| model.where(account_id: ids).delete_all }
    companies.each(&:destroy!)
    users.destroy_all
    Omni::Installation.delete_all
  end

  def person!(account = nil, role = nil)
    user = User.create!(name: 'Race Demo', email: "licence.race.#{SecureRandom.hex(4)}@demo.local", password: 'Password1!')
    return user unless account

    AccountUser.create!(account: account, user: user, role: :administrator)
    Omni::WorkspaceMembership.create!(account: account, user: user, role: role)
    user
  end

  # What each of the two requests ended with; the pause keeps the first one open after it has counted.
  def race(&)
    barrier = Concurrent::CyclicBarrier.new(2)
    Array.new(2) do |i|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          barrier.wait
          yield(i)
          :done
        end
      rescue Omni::ChannelLicenceError, Omni::InvitationError => e
        e.code
      end
    end.map(&:value)
  end

  def slowly(klass, method)
    allow_any_instance_of(klass).to receive(method).and_wrap_original do |original, *args, **options|
      sleep 0.4
      original.call(*args, **options)
    end
  end

  it 'lets one of two companies take the last channel' do
    licence!(channels: 1)
    slowly(Omni::ChannelConfig, :save!)
    results = race do |i|
      Omni::ChannelProvisioner.new(account: companies[i]).create!(kind: 'webchat', attrs: { name: 'Race', tag: "race_#{i}" })
    end
    expect(results).to contain_exactly(:done, :channels_limit_reached)
    expect(Omni::ChannelConfig.where(account: companies).count).to eq(1)
    expect(Inbox.where(account: companies).count).to eq(1)
  end

  it 'lets one of two invited people take the last seat' do
    guests = Array.new(2) { person! }
    invitations = companies.each_with_index.map do |account, i|
      Omni::Invitation.create!(account: account, email: guests[i].email, full_name: 'Race Demo', role: 'agent', delivery: 'link',
                               token_digest: SecureRandom.hex, expires_at: 1.hour.from_now, last_sent_at: Time.current,
                               inviter_user_id: admins[i].id)
    end
    licence!(users: Omni::WorkspaceMembership.active.count + 1)
    slowly(Omni::MemberActions, :sync_account_user!)
    results = race do |i|
      claims = { email: guests[i].email, email_verified: true }
      Omni::InvitationAnswer.new(user: guests[i], claims: claims).accept!(Omni::Invitation.find(invitations[i].id))
    end
    expect(results).to contain_exactly(:done, :licence_seats_full)
    expect(Omni::WorkspaceMembership.active.where(user: guests).count).to eq(1)
  end
end
