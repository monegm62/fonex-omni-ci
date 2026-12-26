# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — auto private reply rules', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Rules API') }
  let(:graph) do
    instance_double(Omni::MetaGraphClient, list_posts: [{ 'post_id' => 'page-1_111111', 'text' => 'Offer',
                                                          'permalink' => 'https://www.facebook.com/acme/posts/pfbid0abc' }])
  end
  let!(:channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'facebook_comments',
      attrs: { name: 'Acme Page Comments', tag: 'acme_api', page_id: 'page-1',
               page_access_token: 'demo-page-token', app_secret: 'demo-app-secret', webhook_verify_token: 'demo-verify' }
    )
  end

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before { allow(Omni::MetaGraphClient).to receive(:new).and_return(graph) }

  def headers(role = 'admin')
    token = OmniJwtTestHelper.build_token('sub' => "sub-cr-#{role}", 'email' => "cr.#{role}@demo.local",
                                          'name' => "#{role} Demo", 'omni_roles' => ["omni_#{role}"])
    { 'Authorization' => "Bearer #{token}" }
  end

  def body = { name: 'Price', channel_config_ids: [channel.id], private_message: 'Hi {name}', keywords: ['price', ' price ', ''] }

  it 'lets an Admin create, change, list and delete a rule, and refuses a supervisor' do
    post '/api/omni/v1/comment-rules', params: body, headers: headers('supervisor'), as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/comment-rules', params: body, headers: headers, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body['rule']).to include('enabled' => false, 'keywords' => ['price'])
    id = response.parsed_body.dig('rule', 'id')

    patch "/api/omni/v1/comment-rules/#{id}", params: { enabled: true }, headers: headers, as: :json
    expect(response.parsed_body.dig('rule', 'enabled')).to be(true)

    get '/api/omni/v1/comment-rules', headers: headers
    expect(response.parsed_body['enabled']).to be(false)
    expect(response.parsed_body['channels'].pluck('id')).to eq([channel.id])
    expect(response.parsed_body['rules'].pluck('id')).to eq([id])

    get '/api/omni/v1/comment-rules/runs', headers: headers
    expect(response.parsed_body['runs']).to eq([])

    delete "/api/omni/v1/comment-rules/#{id}", headers: headers
    expect(Omni::CommentRule.count).to eq(0)
    expect(Omni::AuditLog.where(account_id: workspace.id).pluck(:action))
      .to include('comment_rule.created', 'comment_rule.updated', 'comment_rule.deleted')
  end

  it 'does not show or change a rule of another workspace' do
    other = Account.create!(name: 'Other WS')
    foreign = Omni::CommentRule.new(account: other, name: 'Theirs', private_message: 'x', channel_config_ids: [])
    foreign.save!(validate: false)

    patch "/api/omni/v1/comment-rules/#{foreign.id}", params: { enabled: true }, headers: headers, as: :json
    expect(response).to have_http_status(:not_found)
  end

  it 'lists recent posts and finds one by its link, without fetching the link' do
    get '/api/omni/v1/comment-rules/posts', params: { channel_id: channel.id }, headers: headers
    expect(response.parsed_body['posts'].pluck('post_id')).to eq(['page-1_111111'])

    post '/api/omni/v1/comment-rules/posts',
         params: { channel_id: channel.id, link: 'https://m.facebook.com/acme/posts/pfbid0abc/' }, headers: headers, as: :json
    expect(response.parsed_body.dig('post', 'post_id')).to eq('page-1_111111')

    post '/api/omni/v1/comment-rules/posts',
         params: { channel_id: channel.id, link: 'https://www.facebook.com/acme/posts/222222' }, headers: headers, as: :json
    expect(response.parsed_body.dig('post', 'post_id')).to eq('page-1_222222')

    post '/api/omni/v1/comment-rules/posts',
         params: { channel_id: channel.id, link: 'https://example.test/nothing' }, headers: headers, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
  end
end
