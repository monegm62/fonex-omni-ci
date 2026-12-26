# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::SocialPost do
  include ActiveJob::TestHelper

  let!(:account) { Account.create!(name: 'Acme Posts') }
  let(:graph) { instance_double(Omni::MetaGraphClient) }
  let(:agent) { User.create!(name: 'Agent', email: 'agent.posts@demo.local', password: 'Password1!', confirmed_at: Time.current) }
  let(:channel) do
    Omni::ChannelProvisioner.new(account: account).create!(
      kind: 'instagram_comments',
      attrs: { name: 'Acme IG', tag: 'acme_ig', ig_user_id: 'ig-1', page_access_token: 'demo-token', app_secret: 's' }
    )
  end
  let(:content) do
    { 'text' => 'Summer offer', 'permalink' => 'https://www.instagram.com/p/abc/', 'image' => 'https://scontent.cdninstagram.com/a.jpg' }
  end

  before { allow(Omni::MetaGraphClient).to receive(:new).and_return(graph) }

  def ingest(id, post_id: 'media-1', person: "person-#{id}", advert: nil)
    media = { 'id' => post_id, 'media_product_type' => 'FEED' }.merge(advert.to_h)
    payload = { 'object' => 'instagram',
                'entry' => [{ 'id' => 'ig-1', 'time' => Time.current.to_i,
                              'changes' => [{ 'field' => 'comments',
                                              'value' => { 'id' => id, 'text' => 'Price?', 'media' => media,
                                                           'from' => { 'id' => person, 'username' => 'sam' } } }] }] }
    Omni::MetaCommentsWebhookService.extract_events(payload).each { |event| Omni::MetaCommentIngestJob.perform_now(channel.id, event) }
    Omni::SocialComment.find_by(external_comment_id: id)
  end

  describe 'what the post says' do
    it 'is asked from Meta once, with the first comment, and kept' do
      allow(graph).to receive(:post_content).and_return(content)
      perform_enqueued_jobs { 2.times { |n| ingest("c#{n}") } }

      expect(graph).to have_received(:post_content).once.with(post_id: 'media-1', platform: 'instagram', access_token: 'demo-token')
      expect(described_class.find_by(post_id: 'media-1').as_card)
        .to include(body: 'Summer offer', url: content['permalink'], image_url: content['image'], ad_id: nil, muted: false)
    end

    it 'is that of the original post for a comment under an ad, and names the ad' do
      allow(graph).to receive(:post_content).and_return(content)
      advert = { 'ad_id' => 'ad-9', 'ad_title' => 'Summer', 'original_media_id' => 'media-0' }
      perform_enqueued_jobs { ingest('c1', advert: advert) }

      expect(graph).to have_received(:post_content).with(hash_including(post_id: 'media-0'))
      expect(described_class.find_by(post_id: 'media-1').as_card).to include(ad_id: 'ad-9', ad_title: 'Summer', body: 'Summer offer')
    end

    it 'does not stop the comment when Meta refuses, and is asked for again only later' do
      allow(graph).to receive(:post_content).and_raise(Omni::MetaGraphClient::ApiError.new('no', code: 10))
      perform_enqueued_jobs { 2.times { |n| ingest("c#{n}") } }
      expect(Omni::SocialComment.count).to eq(2)
      expect(graph).to have_received(:post_content).once

      travel(7.hours) { perform_enqueued_jobs { ingest('c3') } }
      expect(graph).to have_received(:post_content).twice
    end

    it 'asks for a picture again when somebody opens the conversation days later, at most once in six hours' do
      allow(graph).to receive(:post_content).and_return(content)
      conversation = nil
      advert = { 'ad_id' => 'ad-9', 'original_media_id' => 'media-0' }
      perform_enqueued_jobs { conversation = ingest('c1', advert: advert).conversation }
      open = -> { perform_enqueued_jobs { 2.times { Omni::SocialPostContent.refresh!(conversation) } } }
      open.call
      expect(graph).to have_received(:post_content).once

      travel(4.days) { open.call }
      expect(graph).to have_received(:post_content).with(hash_including(post_id: 'media-0')).twice

      # A link that Meta no longer gives does not take away what is there.
      allow(graph).to receive(:post_content).and_raise(Omni::MetaGraphClient::ApiError.new('gone', code: 100))
      travel(8.days) { open.call }
      expect(described_class.last.body).to eq('Summer offer')
    end

    it 'keeps no text or picture of a post that somebody else wrote on the page' do
      page = Omni::ChannelProvisioner.new(account: account).create!(
        kind: 'facebook_comments',
        attrs: { name: 'Acme Page', tag: 'acme_fb', page_id: 'page-1', page_access_token: 'demo-token', app_secret: 's' }
      )
      allow(graph).to receive(:post_content) do |post_id:, **|
        content.merge('author' => { 'page-1_1' => 'page-1', 'page-1_2' => 'visitor-7' }[post_id])
      end
      cards = %w[page-1_1 page-1_2 page-1_3].map do |post_id|
        post = described_class.for(page, post_id)
        Omni::SocialPostContentJob.perform_now(post.id)
        post.reload.as_card.slice(:body, :image_url)
      end
      expect(cards).to eq([{ body: 'Summer offer', image_url: content['image'] }, *Array.new(2, { body: nil, image_url: nil })])
    end

    it 'keeps https links only, and asks nothing for a suspended company' do
      allow(graph).to receive(:post_content).and_return(content.merge('image' => 'javascript:alert(1)'))
      perform_enqueued_jobs { ingest('c1') }
      expect(described_class.last.image_url).to be_nil

      account.update!(status: :suspended)
      Omni::CompanyStatus.write_cache!(account)
      perform_enqueued_jobs { ingest('c2', post_id: 'media-2') }
      expect(graph).to have_received(:post_content).once
    end
  end

  describe 'mute' do
    it 'keeps new comments on that post out of the inbox and counts them; other posts go on' do
      Omni::PostMute.new(channel).on!('media-1')
      expect(ingest('c1')).to be_nil
      expect(ingest('c2')).to be_nil
      expect(ingest('c3', post_id: 'media-2')).to be_present
      expect(described_class.find_by(post_id: 'media-1').skipped_comments).to eq(2)
      expect(Conversation.count).to eq(1)
    end

    it 'is over at its end, and when it is taken off' do
      Omni::PostMute.new(channel).on!('media-1', until_at: 1.day.from_now)
      expect(ingest('c1')).to be_nil
      travel(2.days) { expect(ingest('c2')).to be_present }

      post = Omni::PostMute.new(channel).on!('media-1')
      Omni::PostMute.off!(post)
      expect(ingest('c3')).to be_present
    end

    it 'still brings the comments of a customer whom an agent is serving' do
      ingest('c1', person: 'nour').conversation.update!(assignee: agent)
      Omni::PostMute.new(channel).on!('media-1')
      expect(ingest('c2', person: 'nour')).to be_present
      expect(ingest('c3', person: 'other')).to be_nil

      # Also while the agent put it aside; not once it is closed.
      conversation = Conversation.find_by(assignee_id: agent.id)
      conversation.update!(status: :snoozed)
      expect(ingest('c4', person: 'nour')).to be_present
      Conversation.where(assignee_id: agent.id).find_each { |c| c.update!(status: :resolved) }
      expect(ingest('c5', person: 'nour')).to be_nil
    end

    it 'closes the comments that wait, and leaves those of an agent or of another post' do
      waiting = ingest('c1').conversation
      held = ingest('c2').conversation.tap { |c| c.update!(assignee: agent) }
      both = ingest('c3', person: 'nour').conversation
      ingest('c4', post_id: 'media-2', person: 'nour')

      perform_enqueued_jobs { Omni::PostMute.new(channel).on!('media-1') }
      expect(waiting.reload).to be_resolved
      expect([held, both].map { |c| c.reload.status }).to eq(%w[open open])
      closing = Omni::ConversationEvent.where(conversation_id: waiting.id, event_type: 'resolved')
      expect(closing.map(&:metadata)).to eq([{ 'reason' => 'post_muted' }])
    end

    it 'closes nothing when it was taken off before the job ran' do
      waiting = ingest('c1').conversation
      post = Omni::PostMute.new(channel).on!('media-1')
      Omni::PostMute.off!(post)
      Omni::MutedPostCloseJob.perform_now(post.id)
      expect(waiting.reload).to be_open
    end
  end
end
