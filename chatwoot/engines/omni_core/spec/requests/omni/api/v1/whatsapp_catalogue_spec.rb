# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Shapes follow Meta's documentation (Cloud API catalogs, Graph product catalogs); nothing here was
# tried against the real Meta.
RSpec.describe 'Omni API v1 — WhatsApp product catalogue', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Catalogue Demo') }
  let(:graph) { "https://graph.facebook.com/#{MetaGraph.version}" }
  let(:catalog_id) { '30001' }
  let(:items) do
    { 'SKU-1' => { 'retailer_id' => 'SKU-1', 'name' => 'Blue kettle', 'price' => 'EGP 450.00', 'currency' => 'EGP' },
      'SKU-2' => { 'retailer_id' => 'SKU-2', 'name' => 'Red kettle', 'price' => 'EGP 470.00', 'currency' => 'EGP' } }
  end

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    stub_meta
    allow_any_instance_of(Omni::AiServiceClient).to receive(:product_search).and_return('has_source' => false, 'retailer_ids' => [])
  end

  def json(body, status = 200)
    { status: status, body: body.to_json, headers: { 'Content-Type' => 'application/json' } }
  end

  def stub_meta
    stub_request(:get, "#{graph}/20001/product_catalogs")
      .to_return(json('data' => [{ 'id' => catalog_id, 'name' => 'Acme shop' }]))
    stub_request(:get, "#{graph}/10001/whatsapp_commerce_settings")
      .to_return(json('data' => [{ 'is_cart_enabled' => true, 'is_catalog_visible' => true, 'id' => '1' }]))
    stub_request(:get, /#{Regexp.escape("#{graph}/#{catalog_id}/products")}/).to_return do |request|
      filter = CGI.parse(URI.parse(request.uri.to_s).query.to_s)['filter'].first
      wanted = filter && JSON.parse(filter).dig('retailer_id', 'is_any')
      json('data' => wanted ? items.values_at(*wanted).compact : items.values)
    end
    stub_request(:post, "#{graph}/10001/messages")
      .to_return(json('messages' => [{ 'id' => 'wamid.OUT1' }]))
  end

  def provision_user(role:, email:, sub:, account: workspace)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => "#{role.capitalize} Demo",
                                          'omni_roles' => ["omni_#{role}"])
    headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => account.id.to_s }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def whatsapp_config(account, number, suffix)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: number, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-token', 'phone_number_id' => "1000#{suffix}",
                         'business_account_id' => "2000#{suffix}", 'app_secret' => 'demo-meta-app-secret' }
    )
    inbox = Inbox.create!(account: account, name: "Acme WhatsApp #{suffix}", channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud',
                                tag: "acme_cat_#{suffix}", brand_label: 'Acme WA')
  end

  let!(:config) { whatsapp_config(workspace, '+15550109101', '1') }
  let(:admin_h) { provision_user(role: 'admin', email: 'cat.admin@demo.local', sub: 'sub-cat-adm')[1] }
  let(:agent_pair) { provision_user(role: 'agent', email: 'cat.agent@demo.local', sub: 'sub-cat-agt') }
  let(:agent_h) { agent_pair[1] }
  let(:agent) { agent_pair[0] }
  let(:contact) { Contact.create!(account: workspace, name: 'Salma Youssef', phone_number: '+15550101234') }
  let(:conversation) do
    InboxMember.create!(inbox: config.inbox, user: agent)
    link = ContactInbox.create!(contact: contact, inbox: config.inbox, source_id: '15550101234')
    conv = Conversation.create!(account: workspace, inbox: config.inbox, contact: contact, contact_inbox: link, assignee: agent)
    conv.messages.create!(account: workspace, inbox: config.inbox, sender: contact, message_type: :incoming, content: 'Hello')
    conv
  end

  def connect!(headers = admin_h)
    put "/api/omni/v1/channels/#{config.id}/catalogue", params: { catalog_id: catalog_id }, headers: headers, as: :json
  end

  def enable!
    connect!
    patch "/api/omni/v1/channels/#{config.id}/catalogue", params: { enabled: true }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
  end

  def send_products(body, headers = agent_h, conv = conversation)
    post "/api/omni/v1/inbox/conversations/#{conv.id}/products", params: body, headers: headers, as: :json
  end

  def one(*ids)
    { kind: 'products', sections: [{ retailer_ids: ids }], body: 'Here you go', header: 'Kettles' }
  end

  def outbound_interactive
    sent = nil
    expect(a_request(:post, "#{graph}/10001/messages").with { |r| sent = JSON.parse(r.body) }).to have_been_made
    sent
  end

  describe 'the Admin connects a catalogue' do
    it 'is off by default, checks the link with Meta and stays off until switched on' do
      get "/api/omni/v1/channels/#{config.id}/catalogue", headers: admin_h
      expect(response.parsed_body['catalogue']).to include('connected' => false, 'enabled' => false)

      connect!
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['catalogue']).to include(
        'connected' => true, 'enabled' => false, 'catalog_id' => catalog_id, 'catalog_name' => 'Acme shop', 'cart_enabled' => true
      )
      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'channel.catalogue_connected')).to exist
    end

    it 'says that the catalogue exists but is not linked to this WhatsApp account' do
      stub_request(:get, "#{graph}/20001/product_catalogs").to_return(json('data' => []))
      stub_request(:get, "#{graph}/#{catalog_id}").with(query: hash_including({}))
                                                  .to_return(json('id' => catalog_id, 'name' => 'Acme shop'))
      connect!
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['code']).to eq('not_linked')
      expect(config.reload.catalogue_settings).to eq({})
    end

    it 'says that Meta does not find the catalogue' do
      stub_request(:get, "#{graph}/20001/product_catalogs").to_return(json('data' => []))
      stub_request(:get, "#{graph}/#{catalog_id}").with(query: hash_including({}))
                                                  .to_return(json({ 'error' => { 'code' => 100 } }, 400))
      connect!
      expect(response.parsed_body['code']).to eq('not_found')
    end

    it 'says that the token may not read catalogues, without echoing the token' do
      stub_request(:get, "#{graph}/20001/product_catalogs")
        .to_return(json({ 'error' => { 'message' => 'Missing permission', 'code' => 200 } }, 403))
      connect!
      expect(response.parsed_body['code']).to eq('no_permission')
      expect(response.body).not_to include('demo-token')
    end

    it 'refuses an id that is not a number, without asking Meta' do
      put "/api/omni/v1/channels/#{config.id}/catalogue", params: { catalog_id: '1/../me' }, headers: admin_h, as: :json
      expect(response.parsed_body['code']).to eq('invalid_id')
      expect(a_request(:get, /graph/)).not_to have_been_made
    end

    it 'cannot be switched on before it is connected, and disconnecting switches it off' do
      patch "/api/omni/v1/channels/#{config.id}/catalogue", params: { enabled: true }, headers: admin_h, as: :json
      expect(response.parsed_body['code']).to eq('not_connected')

      enable!
      delete "/api/omni/v1/channels/#{config.id}/catalogue", headers: admin_h
      expect(response.parsed_body['catalogue']).to include('connected' => false, 'enabled' => false)
    end

    it 'sends the cart switch to Meta before saving it' do
      setting = stub_request(:post, "#{graph}/10001/whatsapp_commerce_settings?is_cart_enabled=false")
                .to_return(json('success' => true))
      connect!
      patch "/api/omni/v1/channels/#{config.id}/catalogue", params: { cart_enabled: false }, headers: admin_h, as: :json
      expect(setting).to have_been_requested
      expect(response.parsed_body.dig('catalogue', 'cart_enabled')).to be(false)
    end

    it "cannot touch another company's channel" do
      other = Account.create!(name: 'Other Catalogue Demo')
      foreign = whatsapp_config(other, '+15550109102', '9')
      connect!
      put "/api/omni/v1/channels/#{foreign.id}/catalogue", params: { catalog_id: catalog_id }, headers: admin_h, as: :json
      expect(response).to have_http_status(:not_found)
      expect(foreign.reload.catalogue_settings).to eq({})
    end

    it 'is for Admins only' do
      connect!(agent_h)
      expect(response).to have_http_status(:forbidden)
    end
  end

  describe 'the agent sends products' do
    before { enable! }

    it 'tells the conversation that the channel has a catalogue' do
      get "/api/omni/v1/inbox/conversations/#{conversation.id}", headers: agent_h
      expect(response.parsed_body.dig('conversation', 'channel', 'product_catalog')).to be(true)
    end

    it 'searches the Meta catalogue when there is no product source' do
      get "/api/omni/v1/inbox/conversations/#{conversation.id}/products", params: { q: 'kettle' }, headers: agent_h
      expect(response.parsed_body['source']).to eq('catalog')
      expect(response.parsed_body['products'].pluck('retailer_id')).to eq(%w[SKU-1 SKU-2])
      expect(a_request(:get, /products/).with { |r| CGI.unescape(r.uri.to_s).include?('i_contains') }).to have_been_made
    end

    it 'searches the Meta catalogue when omni-ai does not answer' do
      allow_any_instance_of(Omni::AiServiceClient).to receive(:product_search).and_call_original
      stub_request(:post, %r{/v1/runtime/product-search}).to_timeout
      get "/api/omni/v1/inbox/conversations/#{conversation.id}/products", params: { q: 'kettle' }, headers: agent_h
      expect(response.parsed_body['source']).to eq('catalog')
    end

    it 'says that Meta did not answer' do
      stub_request(:get, /products/).to_timeout
      get "/api/omni/v1/inbox/conversations/#{conversation.id}/products", headers: agent_h
      expect(response.parsed_body['code']).to eq('unreachable')
    end

    it "uses the workspace's own search and offers only what the Meta catalogue holds, in its order" do
      allow_any_instance_of(Omni::AiServiceClient).to receive(:product_search)
        .and_return('has_source' => true, 'retailer_ids' => %w[SKU-2 GONE SKU-1])
      get "/api/omni/v1/inbox/conversations/#{conversation.id}/products", params: { q: 'kettle' }, headers: agent_h
      expect(response.parsed_body['source']).to eq('workspace')
      expect(response.parsed_body['products'].pluck('retailer_id')).to eq(%w[SKU-2 SKU-1])
    end

    it 'sends one product as a single-product message and keeps a readable text' do
      send_products(one('SKU-1').except(:header))
      expect(response).to have_http_status(:created)
      message = conversation.messages.order(:id).last
      expect(message.content).to include('Here you go', 'Blue kettle', 'EGP 450.00')
      expect(message.content_attributes['omni_catalogue']['sections'][0]['items'][0]).to include('retailer_id' => 'SKU-1')

      SendReplyJob.perform_now(message.id)
      sent = outbound_interactive
      expect(sent['type']).to eq('interactive')
      expect(sent['to']).to eq('15550101234')
      expect(sent['interactive']).to eq(
        'type' => 'product', 'body' => { 'text' => 'Here you go' },
        'action' => { 'catalog_id' => catalog_id, 'product_retailer_id' => 'SKU-1' }
      )
      expect(message.reload.source_id).to eq('wamid.OUT1')
    end

    it 'sends several as a multi-product message with sections' do
      send_products(kind: 'products', header: 'Kettles', body: 'Pick one',
                    sections: [{ title: 'Blue', retailer_ids: ['SKU-1'] }, { title: 'Red', retailer_ids: ['SKU-2'] }])
      SendReplyJob.perform_now(conversation.messages.order(:id).last.id)
      expect(outbound_interactive['interactive']).to eq(
        'type' => 'product_list', 'header' => { 'type' => 'text', 'text' => 'Kettles' }, 'body' => { 'text' => 'Pick one' },
        'action' => { 'catalog_id' => catalog_id, 'sections' => [
          { 'title' => 'Blue', 'product_items' => [{ 'product_retailer_id' => 'SKU-1' }] },
          { 'title' => 'Red', 'product_items' => [{ 'product_retailer_id' => 'SKU-2' }] }
        ] }
      )
    end

    it 'sends the full catalogue' do
      send_products(kind: 'catalogue', body: 'Have a look')
      SendReplyJob.perform_now(conversation.messages.order(:id).last.id)
      expect(outbound_interactive['interactive']).to eq(
        'type' => 'catalog_message', 'body' => { 'text' => 'Have a look' }, 'action' => { 'name' => 'catalog_message' }
      )
    end

    it "keeps Meta's refusal on the message" do
      stub_request(:post, "#{graph}/10001/messages")
        .to_return(json({ 'error' => { 'message' => 'Product not available', 'code' => 131_009 } }, 400))
      send_products(one('SKU-1'))
      message = conversation.messages.order(:id).last
      SendReplyJob.perform_now(message.id)
      expect(message.reload).to have_attributes(status: 'failed', external_error: 'Product not available')
    end

    it 'refuses a product that is not in the Meta catalogue' do
      send_products(one('SKU-1', 'NOPE'))
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['code']).to eq('not_in_catalog')
      expect(conversation.messages.outgoing).to be_empty
    end

    it "keeps to Meta's limits" do
      many = (1..11).map { |n| { title: "t#{n}", retailer_ids: ["S#{n}"] } }
      untitled = [{ retailer_ids: ['SKU-1'] }, { retailer_ids: ['SKU-2'] }]
      { one(*(1..31).map { |n| "S#{n}" }) => 'too_many_products',
        { kind: 'products', header: 'h', body: 'b', sections: many } => 'too_many_sections',
        one('SKU-1', 'SKU-2').merge(body: '') => 'body_required',
        one('SKU-1', 'SKU-2').merge(header: '') => 'header_required',
        one('SKU-1', 'SKU-2').merge(body: 'x' * 1025) => 'too_long',
        { kind: 'products', header: 'h', body: 'b', sections: untitled } => 'section_title_required',
        { kind: 'products', sections: [] } => 'no_products',
        { kind: 'products', sections: 'SKU-1' } => 'no_products' }.each do |body, code|
        send_products(body)
        expect(response.parsed_body['code']).to eq(code), "#{code}: #{response.body}"
      end
    end

    it 'refuses outside the 24-hour window with the composer\'s words' do
      conversation.messages.incoming.first.update_column(:created_at, 26.hours.ago)
      send_products(one('SKU-1'))
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body).to include('error' => 'window_expired',
                                              'message' => 'Outside 24-hour customer service window; send an approved template instead')
    end

    it 'is refused when the switch is Off, and a queued message is not sent' do
      send_products(one('SKU-1'))
      message = conversation.messages.order(:id).last
      patch "/api/omni/v1/channels/#{config.id}/catalogue", params: { enabled: false }, headers: admin_h, as: :json

      SendReplyJob.perform_now(message.id)
      expect(message.reload.status).to eq('failed')
      expect(a_request(:post, "#{graph}/10001/messages")).not_to have_been_made
      send_products(one('SKU-1'))
      expect(response.parsed_body['code']).to eq('disabled')
    end

    it 'sends nothing for a suspended company' do
      send_products(one('SKU-1'))
      message = conversation.messages.order(:id).last
      Omni::CompanyStatus.new(account: workspace, actor: agent).change!('suspended')
      SendReplyJob.perform_now(message.id)
      expect(a_request(:post, "#{graph}/10001/messages")).not_to have_been_made
      send_products(one('SKU-1'))
      expect(response).to have_http_status(:forbidden)
    end

    it 'lets only the assigned agent send, and only in conversations one may open' do
      stranger_h = provision_user(role: 'agent', email: 'cat.other@demo.local', sub: 'sub-cat-oth')[1]
      send_products(one('SKU-1'), stranger_h)
      expect(response.status).to be_in([403, 404])
      get "/api/omni/v1/inbox/conversations/#{conversation.id}/products", headers: stranger_h
      expect(response.status).to be_in([403, 404])
    end

    it "cannot reach another company's conversation" do
      other = Account.create!(name: 'Other Catalogue Demo')
      foreign = whatsapp_config(other, '+15550109103', '8')
      person = Contact.create!(account: other, name: 'Other')
      link = ContactInbox.create!(contact: person, inbox: foreign.inbox, source_id: '15550104321')
      conv = Conversation.create!(account: other, inbox: foreign.inbox, contact: person, contact_inbox: link)
      send_products(one('SKU-1'), agent_h, conv)
      expect(response).to have_http_status(:not_found)
    end
  end

  describe 'what the customer sends back' do
    def incoming(message)
      Whatsapp::IncomingMessageWhatsappCloudService.new(
        inbox: config.inbox,
        params: { object: 'whatsapp_business_account', entry: [{ changes: [{ value: {
          contacts: [{ profile: { name: 'Salma Youssef' }, wa_id: '15550101234' }],
          messages: [{ from: '15550101234', timestamp: Time.current.to_i.to_s }.merge(message)]
        } }] }] }.with_indifferent_access
      ).perform
      Message.find_by(source_id: message[:id])
    end

    def order(id, lines, text = 'Deliver after 5, call 01000000000 or +15550104444')
      { id: id, type: 'order', order: { catalog_id: catalog_id, text: text, product_items: lines } }
    end

    let(:lines) do
      [{ product_retailer_id: 'SKU-1', quantity: 2, item_price: 450.5, currency: 'EGP' },
       { product_retailer_id: 'SKU-2', quantity: 1, item_price: 470, currency: 'EGP' }]
    end

    it 'stores the cart as a card and as text' do
      message = incoming(order('wamid.ORDER1', lines))
      expect(message.content_attributes['omni_order']).to include(
        'items' => [
          { 'retailer_id' => 'SKU-1', 'quantity' => 2, 'price' => '450.5', 'currency' => 'EGP' },
          { 'retailer_id' => 'SKU-2', 'quantity' => 1, 'price' => '470', 'currency' => 'EGP' }
        ],
        'total' => '1371', 'currency' => 'EGP', 'note' => 'Deliver after 5, call 01000000000 or +15550104444'
      )
      expect(message.content).to include('Order', 'SKU-1', '450.5', 'Total: 1371 EGP', 'Deliver after 5')
      expect(message.attachments).to be_empty
    end

    it 'reads numbers that Meta writes as text' do
      message = incoming(order('wamid.ORDER8', [{ product_retailer_id: 'SKU-1', quantity: '2', item_price: '450.5', currency: 'EGP' }]))
      expect(message.content_attributes['omni_order']).to include(
        'items' => [{ 'retailer_id' => 'SKU-1', 'quantity' => 2, 'price' => '450.5', 'currency' => 'EGP' }], 'total' => '901'
      )
    end

    it 'hears a stop word that comes with a product' do
      product = { catalog_id: catalog_id, product_retailer_id: 'SKU-1' }
      message = incoming(id: 'wamid.STOP1', type: 'text', text: { body: 'STOP' },
                         context: { from: '15550109101', id: 'wamid.X', referred_product: product })
      expect(Omni::CampaignKeywordOptOutHandler.stop_message?(message)).to be(true)
      expect(Omni::CampaignOptOut.for_account(message.account_id).count).to be_positive
    end

    it 'does not make a second message when Meta repeats the webhook' do
      incoming(order('wamid.ORDER2', lines))
      expect { incoming(order('wamid.ORDER2', lines)) }.not_to change(Message, :count)
    end

    it 'bounds a huge cart and survives strange numbers' do
      huge = Array.new(5000) { |n| { product_retailer_id: "S#{n}" * 50, quantity: 1, item_price: 1, currency: 'EGP' } }
      message = incoming(order('wamid.ORDER3', huge, 'n' * 20_000))
      card = message.content_attributes['omni_order']
      expect(card['items'].size).to eq(100)
      expect(card['more']).to eq(4900)
      expect(card['total']).to be_nil
      expect(card['note'].size).to be <= 1024
      expect(message.content.size).to be < 10_000

      odd = [{ product_retailer_id: nil, quantity: 'lots', item_price: 'free', currency: { a: 1 } }, 'junk',
             { product_retailer_id: 'X', quantity: 10**30, item_price: 1.0e300 }]
      message = incoming(order('wamid.ORDER4', odd, nil))
      expect(message.content_attributes.dig('omni_order', 'total')).to be_nil
      expect(message.content).to start_with('Order')

      expect(incoming(id: 'wamid.ORDER5', type: 'order', order: 'broken').content).to eq('Order')
    end

    it 'keeps the product a question is about' do
      product = { catalog_id: catalog_id, product_retailer_id: 'SKU-1' }
      message = incoming(id: 'wamid.ASK1', type: 'text', text: { body: 'Is this still available?' },
                         context: { from: '15550109101', id: 'wamid.X', referred_product: product })
      expect(message.content).to eq("Is this still available?\nProduct: SKU-1")
      expect(message.content_attributes['omni_referred_product']).to eq(
        'catalog_id' => catalog_id, 'retailer_id' => 'SKU-1', 'question' => 'Is this still available?'
      )
    end

    it 'writes the text in the workspace language' do
      workspace.update!(locale: 'ar')
      expect(incoming(order('wamid.ORDER6', lines)).content).to include('طلب', 'الإجمالي')
    end

    it 'shows in the list preview, and is masked where personal data is masked' do
      conversation
      incoming(order('wamid.ORDER7', lines))
      get '/api/omni/v1/inbox/conversations', headers: agent_h
      expect(response.body).to include('Order')

      setting = Omni::WorkspaceSetting.find_or_create_by!(account_id: workspace.id)
      setting.update!(mask_personal_data_enabled: true)
      masked = Omni::PublicApi::Serializer.new(setting)
      text = masked.message(Message.find_by!(source_id: 'wamid.ORDER7'))[:text]
      expect(text).not_to include('15550104444')
    end
  end
end
