# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — private reply to a comment (once, within 7 days)', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Comments Demo') }
  let(:graph) { instance_double(Omni::MetaGraphClient, reply_in_dm: { 'message_id' => 'dm-1' }) }
  let(:channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'facebook_comments',
      attrs: { name: 'Acme Page Comments', tag: 'acme_comments', page_id: 'page-1',
               page_access_token: 'demo-page-token', app_secret: 'demo-app-secret', webhook_verify_token: 'demo-verify' }
    )
  end
  let(:headers) do
    token = OmniJwtTestHelper.build_token('sub' => 'sub-pr-agent', 'email' => 'pr.agent@demo.local',
                                          'name' => 'Agent Demo', 'omni_roles' => ['omni_agent'])
    { 'Authorization' => "Bearer #{token}" }
  end

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before { allow(Omni::MetaGraphClient).to receive(:new).and_return(graph) }

  def comment(commented_at: Time.current)
    payload = {
      'object' => 'page',
      'entry' => [{ 'id' => 'page-1', 'changes' => [{ 'field' => 'feed', 'value' => {
        'item' => 'comment', 'verb' => 'add', 'post_id' => 'page-1_post-1', 'comment_id' => "cmt-#{commented_at.to_i}",
        'from' => { 'id' => 'u-1', 'name' => 'Hana Demo' }, 'message' => 'Price?', 'created_time' => commented_at.to_i
      } }] }]
    }
    event = Omni::MetaCommentsWebhookService.extract_events(payload).first
    Omni::MetaCommentsWebhookService.new.ingest!(channel_config: channel, event: event)
  end

  def reply_dm(row)
    post "/api/omni/v1/social-comments/#{row.id}/reply-dm", params: { message: 'Sent you the details.' }, headers: headers
  end

  it 'sends the first private reply and refuses a second one without calling Meta' do
    row = comment
    reply_dm(row)
    expect(response).to have_http_status(:ok)

    reply_dm(row)
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body['error']).to eq('private_reply_not_allowed')
    expect(graph).to have_received(:reply_in_dm).once
  end

  it 'refuses a comment older than 7 days, even one that reached us just now' do
    reply_dm(comment(commented_at: 8.days.ago))

    expect(response).to have_http_status(:unprocessable_entity)
    expect(graph).not_to have_received(:reply_in_dm)
  end

  it 'allows a comment that is 6 days old' do
    reply_dm(comment(commented_at: 6.days.ago))

    expect(response).to have_http_status(:ok)
  end

  # Security review 2026-12-25, finding 4: with the workgroup limit on, comments follow it.
  it 'hides a comment from an agent outside its workgroup when the workgroup limit is on' do
    row = comment
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)

    reply_dm(row)
    expect(response).to have_http_status(:not_found)
    expect(graph).not_to have_received(:reply_in_dm)

    get "/api/omni/v1/channels/#{channel.id}/comments", headers: headers
    expect(response.parsed_body['comments']).to eq([])

    Omni::WorkspaceSetting.find_by!(account: workspace).update!(filter_by_assigned_workgroup: false)
    reply_dm(row) # with the limit off, every agent of the workspace reaches comments, as before
    expect(response).to have_http_status(:ok)
  end
end
