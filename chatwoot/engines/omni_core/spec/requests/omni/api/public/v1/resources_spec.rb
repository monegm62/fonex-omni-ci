# frozen_string_literal: true

require_relative '../../../../../public_api_helper'

RSpec.describe 'Public API — contacts, conversations, messages, tickets, labels', :public_api, type: :request do
  let!(:workspace) { workspace_with_api('Acme Resources') }
  let!(:other_workspace) { workspace_with_api('Other Resources') }
  let(:inbox) { web_chat(workspace) }
  let(:conversation) { conversation_in(inbox) }
  let(:full_key) { key_for(workspace, *Omni::ApiKey::PERMISSIONS) }

  def setting
    Omni::WorkspaceSetting.find_by!(account_id: workspace.id)
  end

  describe 'contacts' do
    it 'creates, reads and changes a contact, audited under the name of the key' do
      fields = { name: 'Demo Buyer', email: 'Buyer@Example.test', phone_number: '+15550100001', city: 'Cairo' }
      made = call_api(:post, '/contacts', key: full_key, body: fields)['data']
      expect(response).to have_http_status(:created)
      expect(made).to include('name' => 'Demo Buyer', 'email' => 'buyer@example.test', 'city' => 'Cairo', 'labels' => [])

      call_api(:patch, "/contacts/#{made['id']}", key: full_key, body: { city: nil, name: 'Demo Buyer 2' })
      expect(call_api(:get, "/contacts/#{made['id']}", key: full_key)['data'])
        .to include('name' => 'Demo Buyer 2', 'city' => nil, 'email' => 'buyer@example.test')

      rows = Omni::AuditLog.where(account_id: workspace.id, action: %w[contact.created contact.updated])
      expect(rows.map(&:metadata)).to all(include('actor_type' => 'api_key', 'actor_name' => 'Online store'))
      expect(rows.pluck(:actor_user_id)).to all(be_nil)
    end

    it 'finds a contact by the exact address or number only' do
      wanted = Contact.create!(account: workspace, name: 'Wanted', email: 'wanted@example.test', phone_number: '+15550100002')
      Contact.create!(account: other_workspace, name: 'Theirs', email: 'wanted@example.test')
      [{ email: 'WANTED@example.test' }, { phone_number: '+15550100002' }].each do |body|
        expect(call_api(:post, '/contacts/search', key: full_key, body: body)['data'].pluck('id')).to eq([wanted.id])
      end

      ['%@example.test', "' OR 1=1 --", 'wanted@example.tes_', "x') UNION SELECT 1 --"].each do |email|
        expect(call_api(:post, '/contacts/search', key: full_key, body: { email: email })).to include('data' => []), email
      end
      call_api(:post, '/contacts/search', key: full_key, body: { limit: 5 })
      expect(response).to have_http_status(:unprocessable_entity)
    end

    it 'follows a contact that was merged into another' do
      kept = Contact.create!(account: workspace, name: 'Kept')
      Omni::ContactMerge.create!(account_id: workspace.id, removed_contact_id: 987_654, surviving_contact_id: kept.id)
      expect(call_api(:get, '/contacts/987654', key: full_key).dig('data', 'id')).to eq(kept.id)
    end

    it 'sets only custom fields an Admin defined, and shows no other' do
      template = Omni::CustomFieldTemplate.create!(account: workspace, name: 'Tier', entity_type: 'contact')
      Omni::CustomFieldDefinition.create!(account: workspace, template: template, field_key: 'tier', label: 'Tier', field_type: 'text')
      contact = Contact.create!(account: workspace, name: 'Fields', custom_attributes: { 'internal_flag' => 'x' })
      body = call_api(:patch, "/contacts/#{contact.id}", key: full_key, body: { custom_attributes: { tier: 'Gold' } })
      expect(body.dig('data', 'custom_attributes')).to eq('tier' => 'Gold')
      expect(contact.reload.custom_attributes).to eq('internal_flag' => 'x', 'tier' => 'Gold')

      body = call_api(:patch, "/contacts/#{contact.id}", key: full_key, body: { custom_attributes: { internal_flag: 'y' } })
      expect(response).to have_http_status(:unprocessable_entity)
      expect(body.dig('error', 'details')).to eq([{ 'field' => 'custom_attributes.internal_flag', 'code' => 'unknown' }])
    end

    it 'says which field is taken, without the words of the database' do
      Contact.create!(account: workspace, name: 'First', email: 'taken@example.test')
      body = call_api(:post, '/contacts', key: full_key, body: { name: 'Second', email: 'taken@example.test' })
      expect(response).to have_http_status(:unprocessable_entity)
      expect(body.dig('error', 'details')).to eq([{ 'field' => 'email', 'code' => 'taken' }])
    end
  end

  describe 'fields a caller may not set' do
    it 'refuses every field the contract does not name' do
      contact = Contact.create!(account: workspace, name: 'Safe')
      { account_id: other_workspace.id, id: 1, blocked: true, identifier: 'x', contact_type: 2, additional_attributes: {}, tags: ['a'] }
        .each do |field, value|
          body = call_api(:patch, "/contacts/#{contact.id}", key: full_key, body: { name: 'Changed', field => value })
          expect(response.status).to eq(422), field.to_s
          expect(body.dig('error', 'details')).to include('field' => field.to_s, 'code' => 'unknown')
        end
      expect(contact.reload.name).to eq('Safe')

      %w[private sender_id message_type mode content_attributes attachments].each do |field|
        call_api(:post, "/conversations/#{conversation.id}/messages", key: full_key, body: { text: 'Hi', field => 'x' })
        expect(response.status).to eq(422), field
      end
      call_api(:post, '/tickets', key: full_key, body: { subject: 'S', assignee_id: 1 })
      expect(response).to have_http_status(:unprocessable_entity)
      expect(conversation.messages.count + Omni::Ticket.count).to eq(0)
    end

    it 'refuses text that would pull the customer’s data into a message' do
      ['Hello {{contact.email}}', '{% if contact %}x{% endif %}'].each do |text|
        %w[messages notes].each do |kind|
          call_api(:post, "/conversations/#{conversation.id}/#{kind}", key: full_key, body: { text: text })
          expect(response.status).to eq(422), "#{kind}: #{text}"
        end
      end
    end

    it 'checks the form of a call before anything is stored' do
      long = 'x' * 70_000
      cases = {
        '{"name":' => [400, 'invalid_json'], '[]' => [422, 'invalid_request'], 'null' => [400, 'invalid_json'],
        '{"name":"a\\u0000b"}' => [400, 'invalid_json'], "{\"name\":\"\xFF\"}" => [400, 'invalid_json'],
        '{"name":5}' => [422, 'invalid_request'], '{"name":""}' => [422, 'invalid_request'],
        { name: 'A', phone_number: "+15550100009\nx" }.to_json => [422, 'invalid_request'],
        { name: long }.to_json => [413, 'too_large'], "#{'[' * 50}#{']' * 50}" => [400, 'invalid_json']
      }
      cases.each do |raw, (status, code)|
        call_api(:post, '/contacts', key: full_key, body: raw)
        expect([response.status, error_code]).to eq([status, code]), raw.first(40)
        expect(response.parsed_body['error'].keys - %w[code message details request_id]).to eq([])
      end
      call_api(:post, '/contacts', key: full_key, body: 'name=A', headers: { 'CONTENT_TYPE' => 'application/x-www-form-urlencoded' })
      expect(response).to have_http_status(:unsupported_media_type)
      expect(Contact.where(account_id: workspace.id)).to be_empty
    end
  end

  describe 'conversations and messages' do
    it 'lists public messages, and Whispers and Notes only for a key that may read them' do
      message_in(conversation, 'Where is my order?')
      %w[whisper note].each do |kind|
        message_in(conversation, 'Ask the store', sender: key_maker, message_type: :outgoing, private: true,
                                                  content_attributes: { 'omni_kind' => kind })
      end
      message_in(conversation, 'Assigned', sender: nil, message_type: :activity)

      path = "/conversations/#{conversation.id}/messages?order=asc"
      plain = call_api(:get, path, key: key_for(workspace, 'messages:read'))['data']
      expect(plain.map { |m| m.values_at('kind', 'direction', 'text') }).to eq([['message', 'incoming', 'Where is my order?']])
      expect(plain.first['sender']).to eq('type' => 'contact', 'id' => conversation.contact_id)

      notes = call_api(:get, path, key: key_for(workspace, 'messages:read', 'notes:read'))['data']
      expect(notes.pluck('kind')).to eq(%w[message whisper note])
    end

    it 'sends a message under the name of the key, also while an agent has the conversation' do
      agent = User.create!(name: 'Agent', email: 'agent.api@example.test', password: 'Agent-Password1!')
      AccountUser.create!(account: workspace, user: agent, role: :agent)
      InboxMember.create!(inbox: inbox, user: agent)
      message_in(conversation, 'Hello')
      conversation.update!(assignee: agent)

      path = "/conversations/#{conversation.id}/messages"
      sent = call_api(:post, path, key: full_key, body: { text: 'Your order is on its way' })['data']
      expect(response).to have_http_status(:created)
      expect(sent).to include('direction' => 'outgoing', 'kind' => 'message', 'text' => 'Your order is on its way')
      expect(sent['sender']['type']).to eq('api')
      stored = Message.find(sent['id'])
      expect(stored.sender).to have_attributes(class: AgentBot, name: 'Online store', account_id: workspace.id)
      expect(stored.additional_attributes['typed_in_inbox']).to be_nil
      expect(conversation.reload.first_reply_created_at).to be_nil
    end

    it 'adds a Note the customer never sees' do
      note = call_api(:post, "/conversations/#{conversation.id}/notes", key: full_key, body: { text: 'Paid by card' })['data']
      expect(note).to include('kind' => 'note')
      expect(Message.find(note['id'])).to have_attributes(private: true)
    end

    it 'lists and filters conversations' do
      closed = conversation_in(inbox)
      closed.update!(status: :resolved)
      conversation
      expect(call_api(:get, '/conversations?status=resolved', key: full_key)['data'].pluck('id')).to eq([closed.id])
      row = call_api(:get, "/conversations?contact_id=#{conversation.contact_id}", key: full_key)['data'].first
      expect(row).to include('id' => conversation.id, 'number' => conversation.reload.display_id, 'status' => 'open', 'labels' => [])
      expect(row['channel']).to include('kind' => 'webchat')
      call_api(:get, '/conversations?status=nonsense', key: full_key)
      expect(response).to have_http_status(:unprocessable_entity)
    end

    it 'refuses a blocked contact and a comment channel' do
      conversation.contact.update!(blocked: true)
      call_api(:post, "/conversations/#{conversation.id}/messages", key: full_key, body: { text: 'Hi' })
      expect(error_code).to eq('contact_blocked')
      conversation.contact.update!(blocked: false)
      Omni::ChannelConfig.where(inbox_id: inbox.id).update_all(channel_kind: 'facebook_comments')
      call_api(:post, "/conversations/#{conversation.id}/messages", key: full_key, body: { text: 'Hi' })
      expect(error_code).to eq('unsupported_channel')
    end
  end

  describe 'WhatsApp rules' do
    let(:whatsapp) do
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService)
        .to receive_messages(validate_provider_config?: true, sync_templates: true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      allow(Omni::WhatsappWebhookSubscriber).to receive(:call).and_return(true)
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'whatsapp_cloud', attrs: { name: 'WA', tag: 'wa_api', phone_number: '+15550100100', api_key: 'demo-token',
                                         phone_number_id: '111', business_account_id: '222', app_secret: 'demo-secret' }
      ).inbox.tap do |created|
        body = [{ 'type' => 'BODY', 'text' => 'Hello {{1}}' }]
        created.channel.update_columns(message_templates: %w[UTILITY MARKETING].map do |category|
          { 'name' => category.downcase, 'language' => 'en', 'status' => 'approved', 'category' => category, 'components' => body }
        end)
      end
    end
    let(:chat) do
      contact = Contact.create!(account: workspace, name: 'WA', phone_number: '+15550100101')
      conversation_in(whatsapp, contact: contact, source_id: '15550100101')
    end
    let(:path) { "/conversations/#{chat.id}/messages" }

    it 'sends text inside the window only, and a template outside it' do
      call_api(:post, path, key: full_key, body: { text: 'Hi' })
      expect([response.status, error_code]).to eq([422, 'window_expired'])

      template = { name: 'utility', language: 'en', body_params: ['Mona'] }
      sent = call_api(:post, path, key: full_key, body: { template: template })['data']
      expect(sent).to include('kind' => 'template', 'text' => 'Hello Mona')
      expect(sent['sender']['type']).to eq('api')

      message_in(chat, 'Hi there')
      call_api(:post, path, key: full_key, body: { text: 'Hi' })
      expect(response).to have_http_status(:created)
    end

    it 'never sends marketing to somebody who opted out' do
      Omni::CampaignOptOut.create!(account_id: workspace.id, phone_hmac: Omni::PhoneHmac.for_phone('+15550100101'), source: 'keyword')
      call_api(:post, path, key: full_key, body: { template: { name: 'marketing', language: 'en', body_params: ['A'] } })
      expect([response.status, error_code]).to eq([422, 'customer_opted_out'])
      expect(chat.messages.count).to eq(0)
    end

    it 'sends marketing only with a consent on record, which the call can give' do
      template = { name: 'marketing', language: 'en', body_params: ['A'] }
      call_api(:post, path, key: full_key, body: { template: template })
      expect([response.status, error_code]).to eq([422, 'no_consent'])

      call_api(:post, path, key: full_key, body: { template: template.merge(consent_source: 'Checkout box') })
      expect(response).to have_http_status(:created)
      expect(Omni::MarketingConsent.last).to have_attributes(account_id: workspace.id, source: 'Checkout box', created_by: nil)
    end
  end

  describe 'tickets and labels' do
    it 'creates and reads a ticket, and takes a description as text, not markup' do
      fields = { subject: 'Broken screen', description: "<b>Line 1</b>\nLine 2", priority: 'high', due_at: '2027-02-01T10:00:00Z' }
      ticket = call_api(:post, '/tickets', key: full_key, body: fields.merge(conversation_id: conversation.id))['data']
      expect(response).to have_http_status(:created)
      expect(ticket).to include(fields.stringify_keys).and include('status' => 'open', 'conversation_id' => conversation.id,
                                                                   'contact_id' => conversation.contact_id)
      expect(Omni::Ticket.last.description_html).to include('&lt;b&gt;')
      expect(call_api(:get, "/tickets/#{ticket['id']}", key: full_key)['data']).to eq(ticket)
      expect(call_api(:get, '/tickets?status=open', key: full_key)['data'].pluck('id')).to eq([ticket['id']])
    end

    it 'sets labels that exist, on contacts and conversations' do
      Omni::ContactTagService.new(account: workspace, user: key_maker).create!(title: 'vip')
      expect(call_api(:get, '/labels', key: full_key)['data']).to contain_exactly(include('name' => 'vip', 'conversations' => true))

      ["/contacts/#{conversation.contact_id}/labels", "/conversations/#{conversation.id}/labels"].each do |path|
        expect(call_api(:put, path, key: full_key, body: { labels: ['vip'] }).dig('data', 'labels')).to eq(['vip'])
        call_api(:put, path, key: full_key, body: { labels: %w[vip invented] })
        expect(response).to have_http_status(:unprocessable_entity)
        expect(call_api(:put, path, key: full_key, body: { labels: [] }).dig('data', 'labels')).to eq([])
      end
      expect(Label.where(account_id: workspace.id).pluck(:title)).to eq(['vip'])
    end
  end

  describe 'pages' do
    it 'walks a list in a stable order, whatever is added meanwhile' do
      ids = Array.new(5) { |i| Contact.create!(account: workspace, name: "C#{i}").id }
      first = call_api(:get, '/contacts?limit=2', key: full_key)
      expect(first['data'].pluck('id')).to eq(ids.last(2).reverse)
      Contact.create!(account: workspace, name: 'New')
      second = call_api(:get, "/contacts?limit=2&cursor=#{first['next_cursor']}", key: full_key)
      third = call_api(:get, "/contacts?limit=2&cursor=#{second['next_cursor']}", key: full_key)
      expect((second['data'] + third['data']).pluck('id')).to eq(ids.first(3).reverse)
      expect(third['next_cursor']).to be_nil
      expect(call_api(:get, '/contacts?limit=3&order=asc', key: full_key)['data'].pluck('id')).to eq(ids.first(3))
    end

    it 'refuses a limit over 100, a made-up cursor and a parameter it does not know' do
      ['limit=101', 'limit=0', 'limit=x', 'cursor=%27%3B--', 'cursor=aWQ6MSBPUiAx', 'total=1', 'account_id=1', 'limit[]=1'].each do |query|
        call_api(:get, "/contacts?#{query}", key: full_key)
        expect([response.status, error_code]).to eq([422, 'invalid_request']), query
      end
    end
  end

  describe 'masking' do
    before do
      Contact.create!(account: workspace, name: 'Mona +15550100777', email: 'mona@example.test', phone_number: '+15550100777')
      message_in(conversation, 'Call ٠١٠٠٠٠٠٠٠٠٠ or mona@example.test, card 4111 1111 1111 1111, order 1234567')
    end

    it 'follows the workspace’s switches' do
      text = -> { call_api(:get, "/conversations/#{conversation.id}/messages", key: full_key)['data'].first['text'] }
      expect(text.call).to eq('Call ٠١٠٠٠٠٠٠٠٠٠ or mona@example.test, card [card], order 1234567')
      setting.update!(mask_personal_data_enabled: true)
      expect(text.call).to eq('Call [number] or [email], card [number], order 1234567')
      row = call_api(:post, '/contacts/search', key: full_key, body: { phone_number: '+15550100777' })['data'].first
      expect(row).to include('name' => 'Mona [number]', 'email' => '••••', 'phone_number' => '••••77')
      setting.update!(mask_personal_data_enabled: false, mask_card_numbers_enabled: false)
      expect(text.call).to include('4111 1111 1111 1111')
    end
  end
end
