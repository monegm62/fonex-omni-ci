# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# The ad a conversation came from. Every payload and value here is invented.
RSpec.describe 'Omni API v1 — conversation ad source', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Ads Demo') }
  let!(:channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Acme Web', tag: 'acme_ads' })
  end
  let(:whatsapp_referral) do
    { 'source_url' => 'https://fb.example.test/ad', 'source_id' => '1200001', 'source_type' => 'ad',
      'headline' => 'Summer offer', 'body' => 'Half price', 'media_type' => 'image',
      'image_url' => 'https://img.example.test/a.jpg', 'ctwa_clid' => 'clid-secret-1' }
  end

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def headers(role = 'admin')
    token = OmniJwtTestHelper.build_token('sub' => "sub-ad-#{role}", 'email' => "ad.#{role}@demo.local",
                                          'name' => "#{role} Demo", 'omni_roles' => ["omni_#{role}"])
    hdrs = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: hdrs
    hdrs
  end

  def conversation(status: :open, account: workspace, inbox: channel.inbox)
    contact = Contact.create!(account: account, name: 'Ad Customer')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: ci, status: status)
  end

  def message(conv, referral, type: :incoming)
    Message.create!(account: conv.account, inbox: conv.inbox, conversation: conv, message_type: type, content: 'hi',
                    content_attributes: referral ? { 'referral' => referral } : {})
  end

  it 'keeps the first referral of a conversation, once' do
    conv = conversation
    first = message(conv, whatsapp_referral)
    message(conv, whatsapp_referral.merge('source_id' => '999'))

    row = Omni::AdReferral.where(conversation_id: conv.id).sole
    expect(row).to have_attributes(source_id: '1200001', source_type: 'ad', headline: 'Summer offer',
                                   click_id: 'clid-secret-1', message_id: first.id)
  end

  it 'reads the Messenger and Instagram shapes, and drops links that are not https' do
    ads = conversation
    message(ads, { 'source' => 'ADS', 'type' => 'OPEN_THREAD', 'ad_id' => '777', 'ref' => 'spring',
                   'ads_context_data' => { 'ad_title' => 'Spring', 'photo_url' => 'javascript:alert(1)' } })
    link = conversation
    message(link, { 'source' => 'SHORTLINK', 'type' => 'OPEN_THREAD', 'ref' => 'flyer' })
    nothing = conversation
    message(nothing, { 'product' => { 'id' => '1' } })
    outgoing = conversation
    message(outgoing, whatsapp_referral, type: :outgoing)

    expect(Omni::AdReferral.find_by(conversation_id: ads.id))
      .to have_attributes(source_type: 'ad', source_id: '777', ref: 'spring', headline: 'Spring', image_url: nil)
    expect(Omni::AdReferral.find_by(conversation_id: link.id)).to have_attributes(source_type: 'link', ref: 'flyer')
    expect(Omni::AdReferral.where(conversation_id: [nothing.id, outgoing.id])).to be_empty
  end

  it 'takes the referral of a Messenger webhook from the message or the postback' do
    parsed = lambda do |messaging|
      Integrations::Facebook::MessageParser.new({ 'messaging' => messaging }.to_json).referral
    end

    expect(parsed.call({ 'message' => { 'referral' => { 'ad_id' => '1' } } })).to eq('ad_id' => '1')
    expect(parsed.call({ 'postback' => { 'referral' => { 'ref' => 'flyer' } } })).to eq('ref' => 'flyer')
    expect(parsed.call({ 'message' => { 'text' => 'hi' } })).to be_nil
  end

  it 'shows the ad on the conversation, filters the inbox by it, and never sends out the click id' do
    admin = headers
    from_ad = conversation
    message(from_ad, whatsapp_referral)
    plain = conversation
    message(plain, nil)

    get "/api/omni/v1/inbox/conversations/#{from_ad.id}", headers: admin
    expect(response).to have_http_status(:ok)
    expect(response.body).not_to include('clid-secret-1')
    expect(response.body).to include('Summer offer')

    get '/api/omni/v1/inbox/conversations', params: { from_ads: true, scope: 'all' }, headers: admin
    expect(response.parsed_body['conversations'].pluck('id')).to eq([from_ad.id])
    expect(response.parsed_body['conversations'].first['from_ad']).to be(true)
  end

  it 'gives a flow the ad of the conversation' do
    conv = conversation
    msg = message(conv, whatsapp_referral)

    contact = Omni::FlowMessagePayload.new(conv.reload, msg).send(:contact)
    expect(contact).to include(ad_id: '1200001', ad_title: 'Summer offer', ad_source: 'ad')
  end

  it 'reports conversations, resolved, orders and sales per ad, for this workspace, with export' do
    admin = headers
    resolved = conversation
    message(resolved, whatsapp_referral)
    resolved.update!(status: :resolved)
    open_one = conversation
    message(open_one, whatsapp_referral)
    %w[paid cancelled].each_with_index do |status, i|
      Omni::SalesOrder.create!(account: workspace, conversation: resolved, inbox: channel.inbox, external_order_id: "AD-#{i}",
                               source_platform: 'shopify', status: status, amount_cents: 5000, currency: 'EGP',
                               ordered_at: Time.current)
    end
    other = Account.create!(name: 'Other Ads')
    other_cfg = Omni::ChannelProvisioner.new(account: other).create!(kind: 'webchat', attrs: { name: 'O', tag: 'other_ads' })
    message(conversation(account: other, inbox: other_cfg.inbox), whatsapp_referral)

    get '/api/omni/v1/reports/ads', headers: admin
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['rows']).to contain_exactly(
      hash_including('ad_id' => '1200001', 'conversations' => 2, 'resolved' => 1, 'orders' => 1,
                     'sales' => [{ 'currency' => 'EGP', 'amount_cents' => 5000 }])
    )
    expect(response.body).not_to include('clid-secret-1')

    get '/api/omni/v1/reports/ads/export', params: { format: 'csv' }, headers: admin
    expect(response).to have_http_status(:ok)
    expect(response.body).to include('Summer offer', '50.0 EGP')

    get '/api/omni/v1/reports/ads', headers: headers('agent')
    expect(response).to have_http_status(:forbidden)
  end

  it 'loses the referral with its conversation, so an erased contact leaves no click id' do
    conv = conversation
    message(conv, whatsapp_referral)
    conv.destroy!

    expect(Omni::AdReferral.count).to eq(0)
  end
end
