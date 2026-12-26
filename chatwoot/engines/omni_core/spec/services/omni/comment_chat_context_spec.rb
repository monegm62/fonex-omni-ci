# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../meta_webhook_helper'

# A31, A33, A46, A47: what a chat starts with, and that a slow or refused profile call never loses a message.
RSpec.describe 'The first message of a Messenger or Instagram chat', type: :request do
  include MetaWebhookHelper

  let(:account) { Account.create!(name: 'First message demo', locale: 'en') }
  let(:other) { Account.create!(name: 'Other company') }
  let(:page) { connect('messenger', 'page-1', account: account, secret: 'page-secret') }
  let(:instagram) { connect('instagram_dm', 'ig-1', account: account, secret: 'ig-secret') }
  let(:comments) { connect('facebook_comments', 'page-1', account: account, secret: 'page-secret') }

  def write(mid, text,
            from: 'customer-1')
    post_signed('/bot', meta_body('page', 'page-1', messaging: [page_message('page-1', mid, text, from: from)]),
                'page-secret')
  end

  def write_instagram(mid,
                      text)
    post_signed('/webhooks/instagram',
                meta_body('instagram', 'ig-1', messaging: [page_message('ig-1', mid, text)]), 'ig-secret')
  end

  # A comment that got a private message, as a rule leaves it.
  def answered_comment(workspace: account, channel: comments, recipient: 'customer-1')
    contact = Contact.create!(account: workspace, name: 'Hana')
    link = ContactInbox.create!(contact: contact, inbox: channel.inbox, source_id: 'facebook:fan-1')
    conversation = Conversation.create!(account: workspace, inbox: channel.inbox, contact: contact, contact_inbox: link)
    comment = Omni::SocialComment.create!(
      account: workspace, channel_config: channel, conversation: conversation, platform: 'facebook', post_id: 'p',
      body: 'price of the bag?', external_comment_id: SecureRandom.hex(4), dm_replied_at: 1.hour.ago, dm_recipient_id: recipient,
      dm_message_id: 'dm-mid-1'
    )
    conversation.messages.create!(account: workspace, inbox: channel.inbox, message_type: :outgoing, content: 'It is 450. Which size?',
                                  source_id: 'dm-mid-1',
                                  content_attributes: { 'social_reply_kind' => 'private_dm_reply', 'comment_id' => comment.id })
    comment
  end

  it 'starts with the comment and our private message, once, and sends nothing again' do
    page
    answered_comment
    write('m1', 'M')
    write('m2', 'Hello?')

    messages = page.inbox.messages.order(:id)
    expect(messages.pluck(:content,
                          :private)).to eq([['Comment: price of the bag?', true], ['It is 450. Which size?', false], ['M', false],
                                            ['Hello?', false]])
    expect(messages.first.content_attributes['omni_notice']).to eq('comment')
    copy = messages.second
    expect(copy).to have_attributes(source_id: 'dm-mid-1', status: 'delivered', message_type: 'outgoing')
    SendReplyJob.perform_now(copy.id)
    expect(a_request(:post, %r{/messages})).not_to have_been_made
  end

  # Meta sends a copy of everything written to the chat. Here it carries no app id.
  describe "Meta's copy of the private message" do
    let(:answer) { { 'recipient_id' => 'customer-1', 'message_id' => 'dm-mid-1' } }

    def copy
      post_signed('/bot', meta_body('page', 'page-1', messaging: [
                                      { sender: { id: 'page-1' }, recipient: { id: 'customer-1' }, timestamp: 1_700_000_000_000,
                                        message: { mid: 'dm-mid-1', text: 'It is 450. Which size?', is_echo: true } }
                                    ]), 'page-secret')
    end

    { 'after our own write' => false, 'before our own write' => true }.each do |name, copy_first|
      it "is stored once and does not silence the bot when it comes #{name}" do
        page
        comment = answered_comment(recipient: nil)
        copy if copy_first
        Omni::CommentRules::ChatContext.sent!(comment, answer)
        copy unless copy_first
        write('m1', 'M')

        expect(page.inbox.messages.where(source_id: 'dm-mid-1').count).to eq(1)
        expect(texts(page)).to include('It is 450. Which size?', 'M', 'Comment: price of the bag?')
        expect(Omni::AiChannelRuntime.available_to_ai?(page.inbox.conversations.last)).to be(true)
      end
    end
  end

  it "stores the customer's message when the comment cannot be added" do
    page
    answered_comment
    allow(Omni::CommentRules::ChatContext).to receive(:write).and_raise(ActiveRecord::StatementInvalid, 'broken')
    write('m1', 'M')

    expect(texts(page)).to eq(['M'])
    expect(Omni::SocialComment.last.dm_noted_at).to be_nil
  end

  it 'adds nothing for another person or from another company' do
    page
    answered_comment(recipient: 'somebody-else')
    answered_comment(workspace: other, channel: connect('facebook_comments', 'page-9', account: other, secret: 's9'))
    write('m1', 'Hi')

    expect(texts(page)).to eq(['Hi'])
  end

  it 'asks Facebook about a new person only, and never inside the transaction' do
    page
    write('m1', 'One')
    WebMock.reset_executed_requests!
    write('m2', 'Two')

    expect(texts(page)).to eq(%w[One Two])
    expect(a_request(:get, /graph\.facebook\.com/)).not_to have_been_made
  end

  # A40: "messaging_referrals", as Meta documents it.
  it 'keeps where a known person came back from, for one message' do
    page
    write('m1', 'Hi')
    event = { sender: { id: 'customer-1' }, recipient: { id: 'page-1' }, timestamp: 1_700_000_000_000,
              referral: { ref: 'summer', source: 'ADS', type: 'OPEN_THREAD', ad_id: 'ad-77' } }
    post_signed('/bot', meta_body('page', 'page-1', messaging: [event]), 'page-secret')
    write('m2', 'Still there?')
    write('m3', 'Hello')

    referrals = page.inbox.messages.order(:id).map { |message| message.content_attributes.dig('referral', 'ad_id') }
    expect(referrals).to eq([nil, 'ad-77', nil])
  end

  it 'keeps the message when Facebook does not say who wrote it' do
    page
    stub_request(:get, %r{graph\.facebook\.com/.*customer-1}).to_timeout
    write('m1', 'One')

    expect(texts(page)).to eq(['One'])
  end

  [['an error of Meta', lambda { |stub|
    stub.to_return(status: 500, body: { error: { message: 'try later', code: 2 } }.to_json, headers: MetaWebhookHelper::JSON_ANSWER)
  }],
   ['no answer', lambda(&:to_timeout)]].each do |name, answer|
    it "keeps the first Instagram message after #{name}, and fills in the name later" do
      instagram
      profile = %r{graph\.instagram\.com/.*customer-1}
      answer.call(stub_request(:get, profile))
      write_instagram('m1', 'First')
      expect(texts(instagram)).to eq(['First'])

      stub_request(:get, profile).to_return(status: 200, body: { id: 'customer-1', name: 'Mona' }.to_json,
                                            headers: MetaWebhookHelper::JSON_ANSWER)
      write_instagram('m2', 'Second')
      expect(instagram.inbox.contacts.sole.name).to eq('Mona')
    end
  end

  it 'takes an Instagram comment whose id comes as comment_id' do
    channel = connect('instagram_comments', 'ig-2', account: account, secret: 'ig-secret')
    change = instagram_comment('x').tap { |c| c[:value][:comment_id] = c[:value].delete(:id) }
    post_signed('/webhooks/instagram', meta_body('instagram', 'ig-2', changes: [change]), 'ig-secret')

    expect(Omni::SocialComment.where(channel_config_id: channel.id).pluck(:external_comment_id)).to eq(['x'])
  end
end
