# frozen_string_literal: true

require_relative '../../../../../public_api_helper'

# The security review of 2026-12-25: what a key or an Admin could still do.
RSpec.describe 'Public API — review fixes', :public_api, type: :request do
  let!(:workspace) { workspace_with_api('Acme Review') }
  let(:full_key) { key_for(workspace, *Omni::ApiKey::PERMISSIONS) }

  def queries_of(&)
    seen = []
    ActiveSupport::Notifications.subscribed(->(*, payload) { seen << payload[:sql] }, 'sql.active_record', &)
    seen
  end

  def with_limits(limits, &)
    names = limits.transform_keys { |name| "OMNI_RATE_LIMIT_PUBLIC_API_#{name}" }
    before = names.keys.index_with { |name| ENV.fetch(name, nil) }
    names.each { |name, value| ENV[name] = value.to_s }
    travel_to(Time.utc(2027, 1, 7, 10, 0, 10), &)
  ensure
    before.each { |name, value| ENV[name] = value }
  end

  describe 'a company that is not active (1)' do
    # 2 is "closed" on the branch that adds the owner's page: anything but active is closed here.
    { 'suspended' => 1, 'closed' => 2 }.each do |name, status|
      it "is as if the API were Off: #{name}" do
        workspace_with_api('Acme Still Active')
        call_api(:get, '/contacts', key: full_key)
        expect(response).to have_http_status(:ok)

        Account.where(id: workspace.id).update_all("status = #{status}")
        [[:get, '/contacts', nil], [:post, '/contacts', { name: 'A' }]].each do |verb, path, body|
          call_api(verb, path, key: full_key, body: body)
          expect(response.status).to eq(404), "#{verb} #{path}"
        end
        expect(Contact.where(account_id: workspace.id)).to be_empty

        Account.where(id: workspace.id).update_all('status = 0')
        call_api(:get, '/contacts', key: full_key)
        expect(response).to have_http_status(:ok)
      end
    end

    it 'does not keep the paths open for others when it was the only one' do
      Account.where(id: workspace.id).update_all('status = 1')
      call_api(:get, '/contacts')
      expect(response).to have_http_status(:not_found)
    end
  end

  describe 'numbers of custom fields (4)' do
    it 'masks them too' do
      template = Omni::CustomFieldTemplate.create!(account: workspace, name: 'Numbers', entity_type: 'contact')
      %w[other_phone score].each do |field|
        Omni::CustomFieldDefinition.create!(account: workspace, template: template, field_key: field, label: field, field_type: 'number')
      end
      Omni::WorkspaceSetting.find_by!(account_id: workspace.id).update!(mask_personal_data_enabled: true)
      body = { name: 'Numbers', custom_attributes: { other_phone: 15_550_100_042, score: 7.5 } }
      made = call_api(:post, '/contacts', key: full_key, body: body)['data']
      expect(Contact.find(made['id']).custom_attributes['other_phone']).to be_a(Float)
      expect(made['custom_attributes']).to eq('other_phone' => '••••', 'score' => 7.5)
    end
  end

  describe 'exact search while numbers are masked (6)' do
    it 'has a low limit of its own for the whole company' do
      setting = Omni::WorkspaceSetting.find_by!(account_id: workspace.id)
      setting.update!(mask_personal_data_enabled: true)
      expect(Omni::PublicApi::RateLimit::LIMITS.fetch('masked_search').first).to eq(10)
      with_limits('MASKED_SEARCH' => 2) do
        keys = [full_key, key_for(workspace, 'contacts:read')].cycle
        search = lambda do
          call_api(:post, '/contacts/search', key: keys.next, body: { phone_number: '+15550100042' })
          response.status
        end
        expect(Array.new(3) { search.call }).to eq([200, 200, 429])
        expect([error_code, response.headers['X-RateLimit-Limit'], response.headers['Retry-After']]).to eq(%w[rate_limited 2 50])
        call_api(:get, '/contacts', key: full_key)
        expect(response).to have_http_status(:ok)
        setting.update!(mask_personal_data_enabled: false)
        expect(Array.new(3) { search.call }).to eq([200, 200, 200])
      end
    end
  end

  describe 'templates cost money (7)' do
    let(:whatsapp) do
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService)
        .to receive_messages(validate_provider_config?: true, sync_templates: true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      allow(Omni::WhatsappWebhookSubscriber).to receive(:call).and_return(true)
      attrs = { name: 'WA', tag: 'wa_review', phone_number: '+15550100200', api_key: 'demo-token', phone_number_id: '333',
                business_account_id: '444', app_secret: 'demo-secret' }
      template = { 'name' => 'shipped', 'language' => 'en', 'status' => 'approved', 'category' => 'UTILITY',
                   'components' => [{ 'type' => 'BODY', 'text' => 'Sent' }] }
      Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'whatsapp_cloud', attrs: attrs).inbox
                              .tap { |inbox| inbox.channel.update_columns(message_templates: [template]) }
    end
    let(:chat) do
      contact = Contact.create!(account: workspace, name: 'WA', phone_number: '+15550100201')
      conversation_in(whatsapp, contact: contact, source_id: '15550100201')
    end

    def send_template(key: full_key, name: 'shipped', **)
      call_api(:post, "/conversations/#{chat.id}/messages", key: key, body: { template: { name: name, language: 'en' } }, **)
      response.status
    end

    { 'TEMPLATE_MINUTE' => 1.minute, 'TEMPLATE_DAY' => 1.day }.each do |name, window|
      it "stops at the company's limit for #{window.inspect}, over all its keys" do
        with_limits(name => 2) do
          other = key_for(workspace, 'messages:write')
          expect([send_template, send_template(key: other), send_template]).to eq([201, 201, 429])
          expect(error_code).to eq('template_limit_reached')
          expect(response.headers['X-RateLimit-Limit']).to eq('2')
          expect(chat.messages.count).to eq(2)
          travel(window)
          expect(send_template).to eq(201)
        end
      end
    end

    it 'counts only what was sent: no repeat, no refused template, no text' do
      with_limits('TEMPLATE_DAY' => 2) do
        2.times { send_template(idempotency: 'same') }
        3.times { expect(send_template(name: 'unknown')).to eq(422) }
        message_in(chat, 'Hi')
        call_api(:post, "/conversations/#{chat.id}/messages", key: full_key, body: { text: 'Hello' })
        expect(response).to have_http_status(:created)
        expect([send_template, send_template]).to eq([201, 429])
      end
    end
  end

  describe 'callers with IPv6 (10)' do
    it 'counts a whole /64, which one caller can own, as one address' do
      with_limits('ADDRESS' => 3, 'FAILED' => 1) do
        callers = %w[2001:db8:1:2::1 2001:db8:1:2:ffff::9 2001:db8:1:2:3::4]
        statuses = callers.map { |address| call_api(:get, '/contacts', key: 'wrong', address: address).then { response.status } }
        expect(statuses).to eq([401, 429, 429])
        call_api(:get, '/contacts', key: full_key, address: '2001:db8:1:2::77')
        expect(response).to have_http_status(:too_many_requests)
        call_api(:get, '/contacts', key: full_key, address: '2001:db8:1:3::1')
        expect(response).to have_http_status(:ok)
      end
    end
  end

  describe 'the row of the key (11)' do
    it 'is locked for the first message only' do
      conversation = conversation_in(web_chat(workspace))
      send_text = -> { call_api(:post, "/conversations/#{conversation.id}/messages", key: full_key, body: { text: 'Hi' }) }
      locks = Array.new(2) { queries_of(&send_text).grep(/omni"?\."?api_keys.*FOR UPDATE/m).size }
      expect(response).to have_http_status(:created)
      expect(locks).to eq([1, 0])
    end
  end
end
