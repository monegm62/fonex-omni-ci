# frozen_string_literal: true

require_relative '../../../../../public_api_helper'

RSpec.describe 'Public API — permissions, companies, repeats and the contract', :public_api, type: :request do
  let!(:workspace) { workspace_with_api('Acme Permissions') }
  let(:contact) { Contact.create!(account: workspace, name: 'Demo Customer') }
  let(:conversation) { conversation_in(web_chat(workspace), contact: contact) }
  let(:contract) { Omni::PublicApi::Contract }

  # A call of each operation that works when the key may do it.
  bodies = {
    'contacts_search' => { email: 'a@example.test' }, 'contacts_create' => { name: 'New' }, 'contacts_update' => { name: 'Changed' },
    'contacts_labels' => { labels: [] }, 'conversations_labels' => { labels: [] }, 'messages_create' => { text: 'Hi' },
    'notes_create' => { text: 'Note' }, 'tickets_create' => { subject: 'Ticket' }
  }

  def run_operation(operation, key, body, **)
    ids = { '/contacts' => contact, '/conversations' => conversation, '/tickets' => @ticket }
    path = operation.path.sub('{id}') { ids.find { |prefix, _| operation.path.start_with?(prefix) }.last.id.to_s }
    call_api(operation.verb.to_sym, path, key: key, body: body, **)
  end

  before { @ticket = Omni::Ticket.create!(account: workspace, subject: 'Open ticket') }

  describe 'permissions' do
    it 'needs exactly the permission of the contract for every operation, and has none by default' do
      contract.operations.each_value do |operation|
        allowed = key_for(workspace, operation.permission)
        run_operation(operation, allowed, bodies[operation.id])
        expect(response).to be_successful, "#{operation.id} with #{operation.permission}: #{response.status} #{response.body}"

        everything_else = key_for(workspace, *(Omni::ApiKey::PERMISSIONS - [operation.permission]))
        run_operation(operation, everything_else, bodies[operation.id])
        expect([response.status, error_code]).to eq([403, 'forbidden']), "#{operation.id} without #{operation.permission}"
        Omni::ApiKey.delete_all
      end
    end

    it 'cannot be given a permission that does not exist, nor none' do
      [[], ['settings:read'], ['contacts:*'], ['users:read']].each do |given|
        expect { key_for(workspace, *given) }.to raise_error(ActiveRecord::RecordInvalid), given.inspect
      end
    end

    it 'answers a write with the id alone when the key may not read' do
      body = call_api(:patch, "/contacts/#{contact.id}", key: key_for(workspace, 'contacts:write'), body: { name: 'Seen?' })
      expect(body['data']).to eq('id' => contact.id)
      writer = key_for(workspace, 'notes:write', 'messages:read')
      note = call_api(:post, "/conversations/#{conversation.id}/notes", key: writer, body: { text: 'x' })
      expect(note['data'].keys).to eq(['id'])
      row = call_api(:get, "/contacts/#{contact.id}", key: key_for(workspace, 'contacts:read'))['data']
      expect(row).not_to have_key('labels')
    end
  end

  describe 'another company' do
    it 'finds nothing of it, by id, by link or by filter' do
      other = workspace_with_api('Other Company')
      foreign = key_for(other, *Omni::ApiKey::PERMISSIONS)
      contract.operations.each_value.select { |operation| operation.path.include?('{id}') }.each do |operation|
        run_operation(operation, foreign, bodies[operation.id])
        expect([response.status, error_code]).to eq([404, 'not_found']), operation.id
      end
      filters = %W[/conversations?contact_id=#{contact.id} /tickets?conversation_id=#{conversation.id}]
      (%w[/contacts /conversations /tickets /labels] + filters).each do |path|
        expect(call_api(:get, path, key: foreign)['data']).to eq([]), path
      end

      { conversation_id: conversation.id, contact_id: contact.id }.each do |field, id|
        body = call_api(:post, '/tickets', key: foreign, body: { subject: 'S', field => id })
        expect(body.dig('error', 'details')).to eq([{ 'field' => field.to_s, 'code' => 'unknown' }])
      end
      call_api(:get, "/contacts/#{contact.id}", key: foreign, headers: { 'X-Omni-Workspace-Id' => workspace.id.to_s })
      expect(response).to have_http_status(:not_found)
      expect(conversation.messages.count).to eq(0)
    end

    it 'answers for an id of another company as for an id that never was' do
      foreign = key_for(workspace_with_api('Other Company'), 'contacts:read')
      answers = [contact.id, 999_999_999, 10**17].map do |id|
        call_api(:get, "/contacts/#{id}", key: foreign)
        [response.status, response.parsed_body['error'].except('request_id')]
      end
      expect(answers.uniq.size).to eq(1)
    end
  end

  describe 'Idempotency-Key' do
    let(:key) { key_for(workspace, *Omni::ApiKey::PERMISSIONS) }

    it 'does the work once and gives the same record again' do
      first = call_api(:post, '/contacts', key: key, body: { name: 'Once' }, idempotency: 'order-1')
      again = call_api(:post, '/contacts', key: key, body: { name: 'Once' }, idempotency: 'order-1')
      expect(response).to have_http_status(:created)
      expect(response.headers['Idempotent-Replayed']).to eq('true')
      expect(again).to eq(first)
      expect(Contact.where(account_id: workspace.id, name: 'Once').count).to eq(1)

      path = "/conversations/#{conversation.id}/messages"
      sent = Array.new(2) { call_api(:post, path, key: key, body: { text: 'Hi' }, idempotency: 'm-1') }
      expect(sent.map { |answer| answer.dig('data', 'id') }.uniq.size).to eq(1)
      expect(conversation.messages.count).to eq(1)
    end

    it 'is needed for every write' do
      contract.operations.each_value.select { |operation| operation.permission.end_with?(':write') }.each do |operation|
        expect(operation.idempotent).to be(true), operation.id
        run_operation(operation, key, bodies[operation.id], idempotency: nil)
        expect([response.status, error_code]).to eq([400, 'idempotency_key_required']), operation.id
      end
      call_api(:post, '/contacts', key: key, body: { name: 'A' }, idempotency: 'x' * 101)
      expect(error_code).to eq('idempotency_key_required')
    end

    it 'refuses the same value for other work, and keeps the values of two keys apart' do
      call_api(:post, '/contacts', key: key, body: { name: 'One' }, idempotency: 'same')
      call_api(:post, '/contacts', key: key, body: { name: 'Two' }, idempotency: 'same')
      expect([response.status, error_code]).to eq([422, 'idempotency_key_reused'])
      call_api(:post, '/contacts', key: key_for(workspace, 'contacts:write'), body: { name: 'Two' }, idempotency: 'same')
      expect(response).to have_http_status(:created)
    end

    it 'is free again after a call that stored nothing' do
      call_api(:post, '/tickets', key: key, body: { subject: 'S', contact_id: 999_999 }, idempotency: 'retry')
      expect(response).to have_http_status(:unprocessable_entity)
      call_api(:post, '/tickets', key: key, body: { subject: 'S' }, idempotency: 'retry')
      expect(response).to have_http_status(:created)
    end

    it 'keeps no copy of what was sent or answered' do
      call_api(:post, '/contacts', key: key, body: { name: 'Private Name' }, idempotency: 'p-1')
      expect(Omni::ApiRequest.last.attributes.to_json).not_to include('Private Name')
    end
  end

  describe 'errors' do
    it 'hides what went wrong inside, from the caller and from the log' do
      allow(Omni::ContactService).to receive(:new).and_raise(StandardError, 'secret detail +15550100055')
      allow(Rails.logger).to receive(:error)
      call_api(:post, '/contacts', key: key_for(workspace, 'contacts:write'), body: { name: 'A' })
      expect([response.status, error_code]).to eq([500, 'internal_error'])
      expect(response.body).not_to include('secret detail')
      expect(Rails.logger).to have_received(:error).with(/StandardError/)
      expect(Rails.logger).not_to have_received(:error).with(/secret detail/)
    end

    it 'has the same form for a path or a method it does not know' do
      key = key_for(workspace, *Omni::ApiKey::PERMISSIONS)
      [[:get, '/nothing'], [:delete, "/contacts/#{contact.id}"], [:get, '/contacts/1.json'], [:get, '/contacts/abc'], [:get, '/settings']]
        .each do |verb, path|
          call_api(verb, path, key: key)
          expect([response.status, error_code]).to eq([404, 'not_found']), path
        end
    end
  end

  describe 'the contract' do
    it 'names every public route, and no other' do
      routes = Omni::Engine.routes.routes.filter_map do |route|
        path = route.path.spec.to_s
        next unless path.start_with?('/public/v1/') && route.defaults[:action] != 'unknown'

        ["#{route.verb.downcase} #{path.delete_prefix('/public/v1').gsub(/:(\w+)/, '{\1}')}",
         "#{route.defaults[:controller].split('/').last}_#{route.defaults[:action]}"]
      end
      expect(contract.operations.values.map { |o| ["#{o.verb} #{o.path}", o.id] }).to match_array(routes)
    end

    it 'knows the same permissions and events as the product' do
      expect(contract.operations.values.map(&:permission).uniq + ['notes:read']).to match_array(Omni::ApiKey::PERMISSIONS)
      types = contract.document.dig('components', 'schemas', 'WebhookEvent', 'properties', 'type', 'enum')
      expect(types).to match_array(Omni::WebhookEndpoint::EVENTS + [Omni::WebhookDelivery::TEST_EVENT])
    end

    it 'describes every field of every answer' do
      key = key_for(workspace, *Omni::ApiKey::PERMISSIONS)
      message_in(conversation, 'Hello')
      call_api(:put, "/contacts/#{contact.id}/labels", key: key, body: { labels: [] })
      Label.create!(account: workspace, title: 'vip')
      schemas = contract.document.dig('components', 'schemas')
      { '/contacts' => 'Contact', '/conversations' => 'Conversation', '/tickets' => 'Ticket', '/labels' => 'Label',
        "/conversations/#{conversation.id}/messages" => 'Message' }.each do |path, name|
        row = call_api(:get, path, key: key)['data'].first
        expect(row.keys).to match_array(schemas[name]['properties'].keys), name
        errors = JSONSchemer.schema(schemas[name].merge('components' => contract.document['components'])).validate(row).to_a
        expect(errors.map { |error| error['data_pointer'] }).to eq([]), name
      end
    end
  end
end
