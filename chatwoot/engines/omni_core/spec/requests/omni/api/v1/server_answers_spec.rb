# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'
require_relative '../../../../omni_answer_helper'

# The answers of the most used screens, with made-up data and every optional part filled in.
RSpec.describe 'Answers saved for omni-web', type: :request do
  include OmniAnswerHelper

  let!(:workspace) { Account.create!(name: 'Acme Demo') }
  let(:web_token) { channel.inbox.channel.website_token }
  let(:headers) do
    token = OmniJwtTestHelper.build_token('sub' => 'sub-answers', 'email' => 'answers.admin@demo.local', 'name' => 'Admin Demo',
                                          'omni_roles' => ['omni_admin'])
    { 'Authorization' => "Bearer #{token}" }
  end
  let(:admin) do
    get '/api/omni/v1/me', headers: headers
    User.find_by!(email: 'answers.admin@demo.local')
  end
  let!(:channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Acme Webchat', tag: 'answers_web' })
  end
  let(:workgroup) do
    Omni::Workgroup.create!(account: workspace, name: 'Support', chatwoot_team: Team.create!(account: workspace, name: 'support'))
  end
  let(:contact) do
    Contact.create!(
      account: workspace, name: 'Nadia Mansour', email: 'nadia@example.test', phone_number: '+15550100101', location: 'Cairo',
      custom_attributes: { 'plan' => 'gold' },
      additional_attributes: { 'gender' => 'female', 'age' => '34', 'preferred_language' => 'ar', 'country' => 'Egypt',
                               'other_phone_numbers' => ['+15550100102'], 'other_emails' => ['nadia.2@example.test'] }
    )
  end
  let(:conversation) do
    conversation_with(contact, assignee: admin, team: workgroup.chatwoot_team, priority: :high, waiting_since: 5.minutes.ago)
  end

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before do
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(sla_enabled: true, show_metadata: true)
    Omni::ConversationLabel.create!(account: workspace, title: 'VIP Customer', slug: 'vip_customer', color: '#1AB296', position: 1)
    contact.update_labels(['loyal'])
  end

  def conversation_with(person, **attributes)
    contact_inbox = ContactInbox.create!(contact: person, inbox: channel.inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: channel.inbox, contact: person, contact_inbox: contact_inbox, **attributes)
  end

  def write(type, content, chat: conversation, **attributes)
    chat.messages.create!(account: workspace, inbox: chat.inbox, message_type: type, content: content, **attributes)
  end

  def fill_conversation
    conversation.update_labels(['vip_customer'])
    write_messages
    photo = conversation.messages.incoming.last.attachments.new(account_id: workspace.id, file_type: :image)
    photo.file.attach(io: StringIO.new('made-up photo'), filename: 'photo.png', content_type: 'image/png')
    photo.save!
    add_records(conversation.messages.incoming.first)
    add_post
    settle
  end

  # Last: the product's own rules for a new message and a new queue entry have run by now.
  def settle
    conversation.update_columns(assignee_id: admin.id, waiting_since: 5.minutes.ago)
    contact.update_columns(location: 'Cairo')
    Omni::SlaConversation.find_or_initialize_by(conversation_id: conversation.id).update!(
      account_id: workspace.id, terms: { 'name' => 'Standard' }, cycle_started_at: Time.current, resolved_at: nil, kind: 'first_response',
      due_at: 1.hour.from_now, warn_at: 50.minutes.from_now, answer_due_at: 1.hour.from_now, paused: false
    )
  end

  def write_messages
    write(:incoming, 'Is the blue shirt in stock?', sender: contact)
    write(:outgoing, 'Yes, in all sizes.', sender: admin)
    write(:outgoing, 'Asked the store.', sender: admin, private: true, content_attributes: { 'omni_kind' => 'note' })
    write(:outgoing, 'Offer the discount.', sender: admin, private: true, content_attributes: { 'omni_kind' => 'whisper' })
    write(:template, 'How was the service?', content_type: :input_csat)
    write(:activity, 'Conversation was reopened')
    write(:incoming, 'Like this one', sender: contact)
  end

  def add_records(question)
    keys = { account: workspace, conversation: conversation }
    Omni::ConversationSentiment.create!(**keys, ai_sentiment: 'positive', ai_message_id: question.id, evidence_message_ids: [question.id])
    Omni::AdReferral.create!(**keys, message_id: question.id, platform: 'messenger', source_type: 'ad', source_id: 'ad-1',
                                     headline: 'Summer', body: 'New shirts', source_url: 'https://example.com/ad',
                                     image_url: 'https://example.com/ad.png', ref: 'summer', received_at: Time.current)
    Omni::QueueEntry.where(conversation_id: conversation.id).delete_all
    Omni::QueueEntry.create!(**keys, workgroup: workgroup, status: 'assigned', priority: 1, enqueued_at: Time.current,
                                     assigned_at: Time.current, handover_deadline_at: 1.hour.from_now)
    CsatSurveyResponse.create!(**keys, contact: contact, message: conversation.messages.template.last, rating: 5,
                                       feedback_message: 'Quick answer')
    Omni::ConversationEvent.record!(**keys, event_type: 'manual_joined', summary: 'Admin Demo joined', actor: admin)
  end

  def add_post
    Omni::SocialComment.create!(account: workspace, channel_config: channel, conversation: conversation, platform: 'facebook',
                                post_id: 'post-1', body: 'Price?', commenter_name: 'Nadia', external_comment_id: 'comment-1',
                                dm_replied_at: Time.current)
    Omni::SocialPost.for(channel, 'post-1').update!(permalink: 'https://example.com/post', body: 'New shirts', ad_title: 'Summer')
  end

  def answer(path, params = {})
    get "/api/omni/v1/#{path}", params: params, headers: headers
    expect(response).to have_http_status(:ok)
    response.parsed_body
  end

  it 'the list of conversations, and one' do
    fill_conversation
    visitor = Contact.create!(account: workspace, name: '')
    conversation_with(visitor).update_columns(last_activity_at: 1.day.ago)

    expect_saved_answer('inbox-list', answer('inbox/conversations', scope: 'all'))
    expect_saved_answer('inbox-conversation', answer("inbox/conversations/#{conversation.id}"))
  end

  it 'the list of contacts, and one' do
    fill_conversation
    Contact.create!(account: workspace, name: '')
    Omni::Ticket.create!(account: workspace, subject: 'Change the size', contact: contact, conversation: conversation,
                         inbox: channel.inbox, workgroup: workgroup, assignee: admin, created_by_user: admin,
                         priority: 'high', custom_attributes: { 'tags' => ['size'] }, due_at: 1.day.from_now)
    contact.notes.create!(account: workspace, user: admin, content: 'Prefers the evening')

    expect_saved_answer('contacts', answer('contacts'))
    expect_saved_answer('contact', answer("contacts/#{contact.id}"))
  end

  it 'the list of channels, and one of each kind that stands alone' do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService)
      .to receive_messages(validate_provider_config?: true, sync_templates: true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow(Omni::WhatsappWebhookSubscriber).to receive(:call).and_return(true)
    whatsapp = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'whatsapp_cloud', attrs: { name: 'Acme WhatsApp', tag: 'answers_wa', phone_number: '+15550100100', api_key: 'demo-token',
                                       phone_number_id: '111', business_account_id: '222', app_secret: 'demo-secret' }
    )
    whatsapp.inbox.channel.update_columns(
      provider_config: whatsapp.inbox.channel.provider_config.merge('webhook_verify_token' => 'demo-verify-token')
    )
    expect_saved_answer('channels', answer('channels'))
    expect_saved_answer('channel-webchat', answer("channels/#{channel.id}"))
    expect_saved_answer('channel-whatsapp', answer("channels/#{whatsapp.id}"))
  end

  # The names are the web app's types: each must know every value the server can send.
  it 'the values of the lists' do
    expect_saved_answer(
      'lists',
      'Api.ChannelKind' => Omni::ChannelConfig::KINDS,
      "Api.ChannelSummary['connection_status']" => Omni::ChannelConfig::STATUSES,
      "Api.InboxConversationSummary['status']" => Conversation.statuses.keys,
      "Api.InboxMessageItem['message_type']" => Message.message_types.keys,
      'Api.SentimentValue' => Omni::ConversationSentiment::VALUES,
      'Api.SentimentOverrideValue' => Omni::ConversationSentiment::OVERRIDE_VALUES,
      "Api.InboxTicketItem['status']" => Omni::Ticket::STATUSES,
      "Api.InboxTicketItem['priority']" => Omni::Ticket::PRIORITIES,
      "Api.QueueEntryItem['status']" => Omni::QueueEntry::STATUSES,
      "Api.SocialCommentItem['platform']" => Omni::SocialComment::PLATFORMS,
      "NonNullable<Api.OmniUserProfile['role']>" => Omni::Rbac::ROLES
    )
  end
end
