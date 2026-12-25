# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Security review 2026-12-25 (docs/security-review-2026-12-25.md), findings 6, 7, 8 and 18.
RSpec.describe 'Omni API v1 — security review fixes', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Security Review Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-sec-#{role}",
      'email' => "sec.#{role}@demo.local",
      'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  it 'lets only an Admin change the workgroup limit' do
    patch '/api/omni/v1/livechat-settings', params: { filter_by_assigned_workgroup: false },
                                            headers: auth_headers('supervisor'), as: :json
    expect(response).to have_http_status(:forbidden)

    patch '/api/omni/v1/livechat-settings', params: { show_metadata: true },
                                            headers: auth_headers('supervisor'), as: :json
    expect(response).to have_http_status(:ok)

    patch '/api/omni/v1/livechat-settings', params: { filter_by_assigned_workgroup: true },
                                            headers: auth_headers('admin'), as: :json
    expect(response).to have_http_status(:ok)
    expect(Omni::WorkspaceSetting.find_by(account_id: workspace.id).filter_by_assigned_workgroup).to be(true)
  end

  it 'keeps only #RRGGBB widget colours' do
    merged = Omni::ChannelConfig.merge_widget_settings(
      { appearance: { primary_color: 'red}</style><img src=x onerror=alert(1)>', bubble_color: '#112233' } },
      base: Omni::ChannelConfig::DEFAULT_WIDGET_SETTINGS
    )
    expect(merged['appearance']['primary_color']).to eq('#0C646E')
    expect(merged['appearance']['bubble_color']).to eq('#112233')
  end

  it 'gives a comment channel to no AI Agent' do
    client = instance_double(Omni::AiServiceClient,
                             inbox_agent: { 'is_active' => true, 'agent_id' => 'a1', 'routing_percentage' => 100 })
    conversation = Struct.new(:id, :account_id, :inbox_id).new(5, workspace.id, 991)
    allow(Omni::AiChannelRuntime).to receive(:enabled?).and_return(true)

    comments = instance_double(Omni::ChannelConfig, comment_channel?: true)
    allow(Omni::ChannelConfig).to receive(:find_by).with(inbox_id: 991).and_return(comments)
    expect(Omni::AiChannelRuntime.assignment_for(conversation, client: client)).to be_nil

    allow(Omni::ChannelConfig).to receive(:find_by).with(inbox_id: 991).and_return(nil)
    expect(Omni::AiChannelRuntime.assignment_for(conversation, client: client)).to include('agent_id' => 'a1')
  end

  it 'refuses "retry attachment" to a role that may not reply' do
    post '/api/omni/v1/inbox/conversations/1/messages/1/retry-attachment', headers: auth_headers('collaborator')
    expect(response).to have_http_status(:forbidden)
  end

  # Finding 14: a page id is not unique across workspaces.
  it 'gives a page webhook to the channel whose own secret signed it' do
    def comments_channel(account, tag, secret)
      Omni::ChannelProvisioner.new(account: account).create!(
        kind: 'facebook_comments',
        attrs: { name: "Page #{tag}", tag: tag, page_id: 'page-shared', page_access_token: "demo-token-#{tag}",
                 app_secret: secret, webhook_verify_token: "demo-verify-#{tag}" }
      )
    end
    intruder = comments_channel(Account.create!(name: 'Other Demo Workspace'), 'intruder', 'demo-other-secret')
    owner = comments_channel(workspace, 'owner', 'demo-owner-secret')
    expect(intruder.id).to be < owner.id
    body = JSON.generate(
      object: 'page',
      entry: [{ id: 'page-shared', changes: [{ field: 'feed', value: {
        item: 'comment', verb: 'add', post_id: 'page-shared_post-1', comment_id: 'cmt-shared-1',
        from: { id: 'u-9', name: 'Mona Demo' }, message: 'Hello'
      } }] }]
    )
    deliver = lambda do |secret|
      signature = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', secret, body)}"
      post '/api/omni/v1/webhooks/meta/comments',
           params: body, headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => signature }
    end
    allow(Omni::MetaCommentIngestJob).to receive(:perform_later)

    deliver.call('demo-owner-secret')
    expect(response).to have_http_status(:ok)
    expect(Omni::MetaCommentIngestJob).to have_received(:perform_later).with(owner.id, anything).once

    deliver.call('demo-wrong-secret')
    expect(response).to have_http_status(:unauthorized)
  end
end
