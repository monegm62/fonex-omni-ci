# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe NotificationListener do
  let(:account) { Account.create!(name: 'Notices') }
  let(:inbox) { Inbox.create!(account: account, name: 'Web', channel: Channel::WebWidget.create!(account: account, website_url: 'https://shop.example.test')) }
  let(:conversation) do
    contact = Contact.create!(account: account, name: 'New Customer')
    Conversation.create!(account: account, inbox: inbox, contact: contact,
                         contact_inbox: ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(6)))
  end

  def agent(*flags, of: account)
    user = User.create!(email: "notice.#{SecureRandom.hex(4)}@demo.local", name: 'Notice', password: "TestPass1!#{SecureRandom.hex(4)}")
    [account, of].uniq.each { |workspace| AccountUser.create!(account: workspace, user: user, role: :agent) }
    NotificationSetting.where(user_id: user.id).find_each { |setting| setting.update!(selected_email_flags: [], selected_push_flags: []) }
    setting = NotificationSetting.find_by!(user_id: user.id, account_id: of.id)
    setting.update!(flags.to_h { |channel| ["selected_#{channel}_flags", [:"#{channel}_conversation_creation"]] })
    InboxMember.create!(inbox: inbox, user: user)
    user
  end

  def announce!(name = :conversation_created)
    described_class.instance.public_send(name, Events::Base.new(name.to_s, Time.zone.now, conversation: Conversation.find(conversation.id)))
  end

  def told = Notification.where(primary_actor: conversation).pluck(:user_id)

  %i[conversation_created conversation_bot_handoff].each do |event|
    it "tells those who asked for it, by mail or by push (#{event})" do
      wanted = [agent(:email), agent(:push)]
      agent
      agent(:email, of: Account.create!(name: 'Their other company'))
      conversation
      Notification.delete_all
      announce!(event)

      expect(told).to match_array(wanted.map(&:id))
    end
  end

  it 'reads the settings of all agents at once' do
    agent
    conversation
    count = lambda do
      seen = 0
      counter = ->(*, payload) { seen += 1 unless payload[:cached] || payload[:name] == 'SCHEMA' }
      ActiveSupport::Notifications.subscribed(counter, 'sql.active_record') { announce! }
      seen
    end
    count.call
    one = count.call
    8.times { agent }

    expect(count.call).to eq(one)
  end
end
