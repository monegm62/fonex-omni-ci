# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Security review finding 17: a link to a customer's file stops working after a while.
RSpec.describe 'File links', type: :request do
  let!(:workspace) { Account.create!(name: 'Files Demo') }
  let(:attachment) do
    inbox = Inbox.create!(account: workspace, name: 'Api', channel: Channel::Api.create!(account: workspace))
    contact = Contact.create!(account: workspace, name: 'Files Contact')
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.uuid)
    conversation = Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
    message = conversation.messages.new(account: workspace, inbox: inbox, message_type: :incoming, sender: contact)
    record = message.attachments.new(account_id: workspace.id, file_type: :file)
    record.file.attach(io: StringIO.new('demo'), filename: 'demo.txt', content_type: 'text/plain')
    message.save!
    record
  end

  def open_link(url)
    get URI.parse(url).path
    response.status
  end

  it 'serves a message file for a week and no longer' do
    url = attachment.file_url

    travel_to(6.days.from_now) { expect(open_link(url)).to eq(302) }
    travel_to(8.days.from_now) { expect(open_link(url)).to eq(404) }
  end

  it 'gives a customer who got the link by e-mail thirty days' do
    url = attachment.emailed_file_url

    travel_to(29.days.from_now) { expect(open_link(url)).to eq(302) }
    travel_to(31.days.from_now) { expect(open_link(url)).to eq(404) }
  end

  it 'keeps avatars, and images stored inside a received e-mail, working' do
    contact = attachment.message.conversation.contact
    contact.avatar.attach(io: Rails.root.join('spec/assets/avatar.png').open, filename: 'a.png', content_type: 'image/png')
    inline = Class.new { include MailboxHelper }.new.send(:inline_image_url, attachment.file.blob)
    avatar = contact.avatar_url

    travel_to(2.years.from_now) do
      expect(open_link(avatar)).to eq(302)
      expect(open_link(inline)).to eq(302)
    end
  end
end
