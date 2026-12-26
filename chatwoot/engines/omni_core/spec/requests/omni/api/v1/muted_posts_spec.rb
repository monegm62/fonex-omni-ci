# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — muted posts and what a post says', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Muted Posts') }
  let(:graph) { instance_double(Omni::MetaGraphClient, list_posts: []) }
  let!(:channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'facebook_comments',
      attrs: { name: 'Acme Page', tag: 'acme_muted', page_id: 'page-1', page_access_token: 'demo-page-token',
               app_secret: 'demo-app-secret', webhook_verify_token: 'demo-verify' }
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
    token = OmniJwtTestHelper.build_token('sub' => "sub-mp-#{role}", 'email' => "mp.#{role}@demo.local",
                                          'name' => "#{role} Demo", 'omni_roles' => ["omni_#{role}"])
    { 'Authorization' => "Bearer #{token}" }
  end

  def comment!(id, post_id: 'page-1_111111', config: channel)
    event = { channel_kind: 'facebook_comments', platform: 'facebook', external_account_id: 'page-1', post_id: post_id,
              external_comment_id: id, commenter_id: "person-#{id}", commenter_name: 'Sam', body: 'How much?' }
    Omni::MetaCommentIngestJob.perform_now(config.id, event)
    Omni::SocialComment.find_by(channel_config_id: config.id, external_comment_id: id)
  end

  def conversation_path(comment) = "/api/omni/v1/inbox/conversations/#{comment.conversation_id}"

  it 'mutes the post of a conversation for a supervisor, shows it there, and unmutes it' do
    comment = comment!('c1')
    post "#{conversation_path(comment)}/mute-post", headers: headers('agent'), as: :json
    expect(response).to have_http_status(:forbidden)

    # A supervisor who may not open the conversation finds none.
    post "#{conversation_path(comment)}/mute-post", headers: headers('supervisor'), as: :json
    expect(response).to have_http_status(:not_found)
    InboxMember.create!(inbox: channel.inbox, user: User.find_by!(email: 'mp.supervisor@demo.local'))

    until_at = 2.days.from_now.change(usec: 0)
    post "#{conversation_path(comment)}/mute-post", params: { muted_until: until_at.iso8601 }, headers: headers('supervisor'), as: :json
    expect(response).to have_http_status(:created)

    get conversation_path(comment), headers: headers('supervisor')
    expect(response.parsed_body.dig('conversation', 'social_post')).to include(
      'post_id' => 'page-1_111111', 'muted' => true, 'muted_until' => until_at.iso8601
    )

    delete "#{conversation_path(comment)}/mute-post", headers: headers('supervisor')
    expect(response.parsed_body.dig('post', 'muted')).to be(false)
    expect(Omni::AuditLog.where(account_id: workspace.id).pluck(:action)).to include('social_post.muted', 'social_post.unmuted')
  end

  it 'is not for a supervisor who is limited to workgroups, and the screen is told so' do
    comment = comment!('c1')
    get '/api/omni/v1/me', headers: headers('supervisor')
    supervisor = User.find_by!(email: 'mp.supervisor@demo.local')
    InboxMember.create!(inbox: channel.inbox, user: supervisor)
    shown = lambda do |role|
      get conversation_path(comment), headers: headers(role)
      response.parsed_body.dig('conversation', 'social_post', 'can_mute')
    end
    expect(shown.call('supervisor')).to be(true)

    Omni::WorkspaceSetting.find_or_create_by!(account_id: workspace.id).update!(filter_by_assigned_workgroup: true)
    group = Omni::Workgroup.for_account(workspace.id).first ||
            Omni::Workgroup.create!(account: workspace, name: 'Comments', chatwoot_team: Team.create!(account: workspace, name: 'comments'))
    Omni::WorkgroupMember.find_or_create_by!(workgroup: group, user: supervisor)
    comment.conversation.update!(team_id: group.chatwoot_team_id)
    expect(shown.call('supervisor')).to be(false)
    post "#{conversation_path(comment)}/mute-post", headers: headers('supervisor'), as: :json
    expect(response).to have_http_status(:forbidden)
    delete "#{conversation_path(comment)}/mute-post", headers: headers('supervisor')
    expect(response).to have_http_status(:forbidden)

    expect(shown.call('admin')).to be(true)
    post "#{conversation_path(comment)}/mute-post", headers: headers, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('post', 'can_mute')).to be(true)
  end

  it 'refuses an end that is over or is no time' do
    comment = comment!('c1')
    [1.hour.ago.iso8601, 'soon'].each do |wrong|
      post "#{conversation_path(comment)}/mute-post", params: { muted_until: wrong }, headers: headers, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
    end
    expect(Omni::SocialPost.muted.count).to eq(0)
  end

  it 'lets an Admin mute by link in the settings of the channel, a page of them at a time' do
    path = "/api/omni/v1/channels/#{channel.id}/muted-posts"
    post path, params: { link: 'https://www.facebook.com/acme/posts/222222' }, headers: headers('supervisor'), as: :json
    expect(response).to have_http_status(:forbidden)
    post path, params: { link: 'https://example.com/x' }, headers: headers, as: :json
    expect(response.parsed_body['message']).to eq('post_not_found')

    post path, params: { link: 'https://www.facebook.com/acme/posts/222222' }, headers: headers, as: :json
    expect(response.parsed_body['post']).to include('post_id' => 'page-1_222222', 'muted' => true, 'skipped_comments' => 0)
    id = response.parsed_body.dig('post', 'id')
    20.times { |n| Omni::PostMute.new(channel).on!("page-1_9#{n}") }

    get path, headers: headers
    expect(response.parsed_body['posts'].size).to eq(20)
    expect(response.parsed_body['more']).to be(true)
    get path, params: { page: 2 }, headers: headers
    expect(response.parsed_body['posts'].pluck('id')).to eq([id])

    delete "#{path}/#{id}", headers: headers
    expect(response).to have_http_status(:ok)
    expect(Omni::SocialPost.find(id)).not_to be_muted
  end

  it 'reaches no post, channel or conversation of another workspace' do
    other = Account.create!(name: 'Other Muted Posts')
    theirs = Omni::ChannelProvisioner.new(account: other).create!(
      kind: 'facebook_comments', attrs: { name: 'Theirs', tag: 'their_page', page_id: 'page-2', page_access_token: 't', app_secret: 's' }
    )
    comment = comment!('t1', post_id: 'page-2_1', config: theirs)
    muted = Omni::PostMute.new(theirs).on!('page-2_1')

    get "/api/omni/v1/channels/#{theirs.id}/muted-posts", headers: headers
    expect(response).to have_http_status(:not_found)
    delete "/api/omni/v1/channels/#{channel.id}/muted-posts/#{muted.id}", headers: headers
    expect(response).to have_http_status(:not_found)
    post "#{conversation_path(comment)}/mute-post", headers: headers, as: :json
    expect(response).to have_http_status(:not_found)
    expect(muted.reload).to be_muted
  end
end
