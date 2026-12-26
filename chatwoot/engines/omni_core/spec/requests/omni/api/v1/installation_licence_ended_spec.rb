# frozen_string_literal: true

require_relative '../../../../omni_privacy_helper'
require_relative '../../../../omni_licence_helper'

# The promise of the licence, through the real entry points: only additions stop.
RSpec.describe 'Omni API v1 — what goes on after the licence ended', type: :request do
  include_context 'with privacy requests'
  include_context 'with a licence key'

  let(:contact) { new_contact }
  let(:conversation) { conversation_for(contact, status: :open, assignee: admin) }

  before do
    travel_to(80.days.ago) { licence!(ends_on: 40.days.from_now.to_date.iso8601, companies: 1, users: 1, channels: 1) }
    expect(Omni::InstallationLicence.refusal(:campaigns)).to eq(:licence_ended)
  end

  it 'erases a customer, and exports one' do
    say(conversation, 'My number is +15550100042')
    export = run_all(service.create!(person('contact', contact), kind: 'export'))
    expect(export.status).to eq('completed')
    expect(erase!('contact', contact).status).to eq('completed')
    expect(contact.reload).to have_attributes(name: "Former customer ##{contact.id}", phone_number: nil)
  end

  it 'takes a customer’s message from the webhook' do
    number = whatsapp.phone_number
    whatsapp.update_columns(provider_config: whatsapp.provider_config.merge('app_secret' => 'race-secret'))
    value = { messaging_product: 'whatsapp', contacts: [{ profile: { name: 'Mona Demo' }, wa_id: '15550100042' }],
              metadata: { phone_number_id: whatsapp.provider_config['phone_number_id'], display_phone_number: number.delete('+') },
              messages: [{ from: '15550100042', id: 'wamid.IN', timestamp: Time.current.to_i.to_s, type: 'text',
                           text: { body: 'Hello' } }] }
    body = { object: 'whatsapp_business_account',
             entry: [{ id: 'waba-1', time: Time.current.to_i, changes: [{ field: 'messages', value: value }] }] }.to_json
    signature = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', 'race-secret', body)}"

    perform_enqueued_jobs(only: Webhooks::WhatsappEventsJob) do
      post "/webhooks/whatsapp/#{number}", params: body,
                                           headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => signature }
    end
    expect(response).to have_http_status(:ok)
    expect(Message.where(account_id: workspace.id, message_type: :incoming).pluck(:content)).to eq(['Hello'])
  end

  it 'sends an answer to the customer' do
    say(conversation, 'Hello')
    stub_request(:post, %r{graph\.facebook\.com/.+/messages})
      .to_return(status: 200, body: { messages: [{ id: 'wamid.OUT' }] }.to_json, headers: { 'Content-Type' => 'application/json' })
    post "/api/omni/v1/inbox/conversations/#{conversation.id}/messages", params: { mode: 'message', content: 'Good morning' },
                                                                         headers: admin_h, as: :json
    expect(response).to have_http_status(:created), response.body
    message = conversation.messages.outgoing.last
    SendReplyJob.perform_now(message.id)
    expect(message.reload).to have_attributes(content: 'Good morning', source_id: 'wamid.OUT')
  end
end
