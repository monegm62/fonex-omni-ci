# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Who the customer is, for the tools of an AI Agent: what the channel shows, never what somebody typed.
RSpec.describe 'Omni internal API — AI customers', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme AI Customers') }
  let(:secret) { 'ai-customers-spec-secret' }
  let(:contact) do
    Contact.create!(account: workspace, name: 'Mona Fake', email: 'mona@example.test', phone_number: '+15550100001')
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret) { example.run }
  end

  def ask(conversation, account_id: workspace.id, issuer: 'omni-ai')
    token = Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: account_id, secret: secret)
    get "/api/omni/internal/v1/ai_customers/#{conversation.id}", headers: { 'Authorization' => "Bearer #{token}" }
  end

  def conversation_on(channel, source_id)
    inbox = channel.inbox || Inbox.create!(account: workspace, channel: channel, name: "Inbox #{SecureRandom.hex(3)}")
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: source_id)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
  end

  def whatsapp(source_id)
    channel = create(:channel_whatsapp, account: workspace, provider: 'whatsapp_cloud', sync_templates: false,
                                        validate_provider_config: false)
    conversation_on(channel, source_id)
  end

  it 'names the number that writes on WhatsApp, not the one on the contact' do
    ask(whatsapp('15550100002'))
    expect(response.parsed_body).to eq('contact_id' => contact.id, 'identifier' => nil, 'phone' => '+15550100002',
                                       'phone_proof' => 'sender', 'email' => nil, 'email_proof' => nil)
  end

  it 'has no phone when WhatsApp hides it behind a user id' do
    ask(whatsapp('EG.1234567890'))
    expect(response.parsed_body).to include('phone' => nil, 'phone_proof' => nil)
  end

  it 'does not take the word of another WhatsApp provider for the number' do
    conversation = whatsapp('15550100002')
    conversation.inbox.channel.update_column(:provider, 'default')
    ask(conversation)
    expect(response.parsed_body).to include('phone' => nil, 'phone_proof' => nil)
  end

  it 'names the address an e-mail answer goes to' do
    channel = Channel::Email.create!(account: workspace, email: 'help@example.test')
    ask(conversation_on(channel, 'mona@example.test'))
    expect(response.parsed_body).to include('email' => 'mona@example.test', 'email_proof' => 'reply_address', 'phone' => nil)
  end

  it 'proves nothing on a web chat but the id the site signed' do
    channel = Channel::WebWidget.create!(account: workspace, website_url: 'https://shop.example.test')
    ask(conversation_on(channel, 'id:customer-7'))
    expect(response.parsed_body).to include('identifier' => 'customer-7', 'phone' => nil, 'email' => nil)
    ask(conversation_on(Channel::WebWidget.create!(account: workspace, website_url: 'https://two.example.test'), SecureRandom.uuid))
    expect(response.parsed_body).to include('identifier' => nil, 'phone' => nil, 'email' => nil)
  end

  it 'answers omni-ai only, and only for its own workspace' do
    conversation = whatsapp('15550100002')
    ask(conversation, issuer: 'omni-core')
    expect(response).to have_http_status(:unauthorized)
    ask(conversation, account_id: Account.create!(name: 'Other AI Customers').id)
    expect(response).to have_http_status(:not_found)
  end
end
