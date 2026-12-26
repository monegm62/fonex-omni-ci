# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Auto private replies: which comment gets a private message, and every reason it does not.
RSpec.describe 'Omni comment rules' do
  include ActiveJob::TestHelper
  include ActiveSupport::Testing::TimeHelpers

  let!(:workspace) { Account.create!(name: 'Acme Rules Demo') }
  let(:graph) { instance_double(Omni::MetaGraphClient, reply_in_dm: { 'message_id' => 'dm-1' }, reply_to_comment: { 'id' => 'pub-1' }) }
  let!(:channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'facebook_comments',
      attrs: { name: 'Acme Page Comments', tag: 'acme_rules', page_id: 'page-1',
               page_access_token: 'demo-page-token', app_secret: 'demo-app-secret', webhook_verify_token: 'demo-verify' }
    )
  end
  let!(:setting) { Omni::WorkspaceSetting.find_or_create_by!(account: workspace).tap { |s| s.update!(comment_rules_enabled: true) } }
  let!(:rule) { make_rule }

  before do
    allow(Omni::MetaGraphClient).to receive(:new).and_return(graph)
    Redis::Alfred.with { |conn| conn.keys('omni:public_reply:*').each { |key| conn.del(key) } }
  end

  def wordings = (1..5).map { |n| "Check your messages #{n}" }

  def make_rule(**attrs)
    Omni::CommentRule.create!({ account: workspace, name: 'Price', enabled: true, channel_config_ids: [channel.id],
                                keywords: %w[سعر price], private_message: 'Hello {name}, details inside.' }.merge(attrs))
  end

  def webhook(id: 'cmt-1', from: 'u-1', name: 'Hana Demo', text: 'كام السعر؟ price', post: 'page-1_post-1', verb: 'add', at: Time.current)
    { 'object' => 'page', 'entry' => [{ 'id' => 'page-1', 'changes' => [{ 'field' => 'feed', 'value' => {
      'item' => 'comment', 'verb' => verb, 'post_id' => post, 'comment_id' => id,
      'from' => { 'id' => from, 'name' => name }, 'message' => text, 'created_time' => at.to_i
    } }] }] }
  end

  def deliver(**)
    event = Omni::MetaCommentsWebhookService.extract_events(webhook(**)).first
    Omni::MetaCommentIngestJob.perform_now(channel.id, event.stringify_keys)
  end

  def send_queued
    perform_enqueued_jobs(only: Omni::CommentRuleSendJob)
  end

  def run_for(comment_id)
    Omni::CommentRuleRun.find_by(social_comment_id: Omni::SocialComment.find_by!(external_comment_id: comment_id).id)
  end

  def refuse(code, subcode = nil)
    allow(graph).to receive(:reply_in_dm).and_raise(Omni::MetaGraphClient::ApiError.new('Meta says no', code: code, subcode: subcode))
  end

  describe Omni::CommentRules::KeywordMatch do
    it 'folds hamza, ta marbuta, tashkeel and Arabic digits, and matches whole words only' do
      expect(described_class.any?(['اسعار'], 'أَسْعَار؟')).to be(true)
      expect(described_class.any?(['شنطه'], 'عندكم شنطة!')).to be(true)
      expect(described_class.any?(['مقاس 42'], 'محتاج مقاس ٤٢ لو سمحت')).to be(true)
      # The article is part of the word in writing only, as for the stop keywords.
      expect(described_class.any?(['سعر'], 'السعر كام')).to be(true)
      expect(described_class.any?(['سعر'], 'سعره كام')).to be(false)
      expect(described_class.any?(['price'], 'priceless')).to be(false)
      expect(described_class.any?([], 'anything')).to be(true)
    end
  end

  it 'sends one private message with the name, records it, and queues nothing again on redelivery' do
    deliver
    deliver
    send_queued

    comment = Omni::SocialComment.find_by!(external_comment_id: 'cmt-1')
    expect(graph).to have_received(:reply_in_dm).once.with(hash_including(comment_id: 'cmt-1', message: 'Hello Hana Demo, details inside.'))
    expect(run_for('cmt-1')).to have_attributes(status: 'sent', attempts: 1)
    expect(comment.dm_replied_at).to be_present
    sent = comment.conversation.messages.outgoing.last
    expect(sent.content_attributes).to include('social_reply_kind' => 'private_dm_reply', 'omni_comment_rule_id' => rule.id)
    expect(graph).not_to have_received(:reply_to_comment)
  end

  it 'posts one of the public replies, and does not treat its echo as a new comment' do
    rule.update!(public_replies: wordings)
    deliver
    send_queued
    deliver(id: 'pub-1', from: 'page-1', text: 'Check your messages 1 price')

    expect(graph).to have_received(:reply_to_comment).once
    expect(Omni::SocialComment.where(external_comment_id: 'pub-1')).not_to exist
  end

  it 'wants five different public replies, and leaves a rule saved before that alone' do
    expect { rule.update!(public_replies: ['Check your messages', 'check your  messages', 'b', 'c', 'd']) }
      .to raise_error(ActiveRecord::RecordInvalid, /at least 5 different/)
    rule.update_columns(public_replies: ['Check your messages'])
    rule.reload.update!(enabled: false)
    rule.update!(enabled: true, name: 'Still works')

    deliver
    send_queued
    expect(graph).to have_received(:reply_to_comment).once
  end

  it 'posts at most 30 public replies an hour on a page, never the same twice in a row, and still sends every private message' do
    rule.update!(public_replies: wordings)
    posted = []
    allow(graph).to receive(:reply_to_comment) { |args| { 'id' => "pub-#{(posted << args[:message]).size}" } }
    with_modified_env(OMNI_COMMENT_DM_PER_MINUTE: '100') do
      32.times { |n| deliver(id: "many-#{n}", from: "person-#{n}") }
      send_queued
    end

    expect(graph).to have_received(:reply_in_dm).exactly(32).times
    expect(posted.size).to eq(30)
    expect(posted.each_cons(2)).to all(satisfy { |one, two| one != two })
    expect(Omni::CommentRuleRun.where(status: 'sent', reason: 'public_reply_limit').count).to eq(2)

    travel_to(61.minutes.from_now) do
      deliver(id: 'later', from: 'late-person')
      send_queued
    end
    expect(posted.size).to eq(31)
  end

  it 'does nothing while the workspace switch is off, the rule is off, or the words or post do not match' do
    setting.update!(comment_rules_enabled: false)
    deliver(id: 'a')
    setting.update!(comment_rules_enabled: true)
    rule.update!(enabled: false)
    deliver(id: 'b')
    rule.update!(enabled: true)
    deliver(id: 'c', text: 'nice')
    rule.update!(post_scope: 'specific', posts: [{ 'post_id' => 'page-1_other' }])
    deliver(id: 'd')

    expect(Omni::CommentRuleRun.count).to eq(0)
  end

  it 'never answers our own page, a comment from before the rule, or a second comment of one person on a post' do
    deliver(id: 'own', from: 'page-1')
    deliver(id: 'first')
    deliver(id: 'second')
    deliver(id: 'elsewhere', post: 'page-1_post-2')
    send_queued

    expect(run_for('second')).to have_attributes(status: 'skipped', reason: 'already_replied_to_person')
    expect(graph).to have_received(:reply_in_dm).twice
    expect(Omni::CommentRuleRun.count).to eq(3)
  end

  it 'skips a comment older than 7 days, and one a person already answered privately' do
    deliver(id: 'old', at: 8.days.ago)
    deliver(id: 'manual', from: 'u-2')
    Omni::SocialComment.find_by!(external_comment_id: 'manual').update!(dm_replied_at: Time.current)
    send_queued

    expect(run_for('old')).to have_attributes(status: 'skipped', reason: 'too_old')
    expect(run_for('manual')).to have_attributes(status: 'skipped', reason: 'already_replied')
    expect(graph).not_to have_received(:reply_in_dm)
  end

  it 'skips a comment deleted or hidden before its turn' do
    deliver(id: 'gone')
    deliver(id: 'hid', from: 'u-2')
    deliver(id: 'gone', verb: 'remove')
    deliver(id: 'hid', verb: 'hide')
    send_queued

    expect(run_for('gone')).to have_attributes(status: 'skipped', reason: 'hidden_or_deleted')
    expect(run_for('hid')).to have_attributes(status: 'skipped', reason: 'hidden_or_deleted')
    expect(graph).not_to have_received(:reply_in_dm)
  end

  it 'keeps to the page rate and leaves the rest queued for later' do
    with_modified_env(OMNI_COMMENT_DM_PER_MINUTE: '2') do
      3.times { |i| deliver(id: "r#{i}", from: "u-#{i}") }
      send_queued
      expect(Omni::CommentRuleRun.order(:id).pluck(:status)).to eq(%w[sent sent queued])
      expect(Omni::CommentRuleSendJob).to have_been_enqueued.at_least(:once)

      travel 2.minutes
      Omni::CommentRuleSendJob.perform_now(Omni::CommentRuleRun.order(:id).last.id)
    end
    expect(graph).to have_received(:reply_in_dm).exactly(3).times
  end

  # A32: an employee answers in the Facebook app.
  it 'makes no conversation out of a comment of the page itself' do
    expect { deliver(id: 'own-1', from: 'page-1', name: 'Acme Page', text: 'price is 450') }.not_to change(Conversation, :count)
    expect(Omni::SocialComment.where(external_comment_id: 'own-1')).not_to exist
  end

  # A23: Meta refuses the page, whichever rule happened to ask.
  it 'stops every rule for the refused page only, with one alert, until the rule is turned on again' do
    other = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'facebook_comments', attrs: { name: 'Second Page', tag: 'acme_second', page_id: 'page-2', page_access_token: 'demo-2',
                                          app_secret: 'demo-app-secret', webhook_verify_token: 'demo-verify-2' }
    )
    both = make_rule(name: 'Both', keywords: ['size'], channel_config_ids: [channel.id, other.id])
    elsewhere = make_rule(name: 'Elsewhere', keywords: ['colour'], channel_config_ids: [other.id])
    refuse(368)
    deliver
    send_queued

    expect([rule, both, elsewhere].map { |one| one.reload.paused_code }).to eq(['368', nil, nil])
    expect(both.paused_channels.keys).to eq([channel.id.to_s])
    alert = Omni::AuditLog.where(action: 'comment_rule.paused', account_id: workspace.id).sole
    expect(alert.metadata).to include('channel' => channel.inbox.name)

    # The rule of both pages goes on at the second one.
    allow(graph).to receive(:reply_in_dm).and_return({ 'message_id' => 'dm-2' })
    deliver(id: 'cmt-2', from: 'u-2', text: 'size?')
    event = Omni::MetaCommentsWebhookService.extract_events(webhook(id: 'cmt-3', from: 'u-3', text: 'size?', post: 'page-2_post-1')).first
    Omni::MetaCommentIngestJob.perform_now(other.id, event.merge(external_account_id: 'page-2').stringify_keys)
    send_queued
    expect(Omni::CommentRuleRun.where(comment_rule_id: both.id).pluck(:channel_config_id, :status)).to eq([[other.id, 'sent']])

    both.update!(enabled: false)
    both.update!(enabled: true)
    expect(both.paused_channels).to eq({})
  end

  [80_001, 80_002].each do |code|
    it "waits after Meta's limit #{code} and keeps the comment" do
      refuse(code)
      deliver
      send_queued

      expect(run_for('cmt-1')).to have_attributes(status: 'queued', reason: 'rate_limited')
      expect(rule.reload.paused_reason).to be_nil
    end
  end

  it 'pauses the rule when Meta says the page is restricted, frees the comment, and sends nothing more' do
    refuse(10, 1_893_063)
    deliver(id: 'p1')
    deliver(id: 'p2', from: 'u-2')
    send_queued

    expect(rule.reload).to have_attributes(paused_code: '10/1893063', paused_reason: 'Meta says no')
    expect(run_for('p1')).to have_attributes(status: 'failed', reason: 'page_refused')
    expect(run_for('p2')).to have_attributes(status: 'skipped', reason: 'rule_paused')
    expect(Omni::SocialComment.find_by!(external_comment_id: 'p1').dm_replied_at).to be_nil
    expect(Omni::AuditLog.where(action: 'comment_rule.paused', account_id: workspace.id).count).to eq(1)

    rule.update!(enabled: false)
    rule.update!(enabled: true)
    expect(rule.paused_reason).to be_nil
  end

  it 'waits and tries again on a rate limit, never resends when the outcome is unknown, and drops one person' do
    refuse(613)
    deliver(id: 'rl')
    Omni::CommentRuleSendJob.perform_now(run_for('rl').id)
    expect(run_for('rl')).to have_attributes(status: 'queued', reason: 'rate_limited', attempts: 1)

    refuse(nil)
    Omni::CommentRuleSendJob.perform_now(run_for('rl').id)
    expect(run_for('rl')).to have_attributes(status: 'failed', reason: 'unknown_outcome')
    expect(Omni::SocialComment.find_by!(external_comment_id: 'rl').dm_replied_at).to be_present

    refuse(10, 2_018_278)
    deliver(id: 'one', from: 'u-2')
    Omni::CommentRuleSendJob.perform_now(run_for('one').id)
    expect(run_for('one')).to have_attributes(status: 'failed', reason: 'meta_refused')
    expect(rule.reload.paused_reason).to be_nil
  end

  it 'lets only the rule answer where an AI Agent and a flow are on' do
    Omni::FlowWorkspace.create!(account: workspace, active: true)
    with_modified_env(OMNI_AI_ENABLED: 'true', OMNI_AI_URL: 'http://ai.test', OMNI_SERVICE_TOKEN_SECRET: 'rules-spec') do
      deliver(id: 'ai')
      expect(enqueued_jobs.map { |job| job['job_class'] }).not_to include('Omni::InboundDispatchJob')
      # The AI job may be queued, but it finds no agent for a comment channel and sends nothing.
      perform_enqueued_jobs(only: [Omni::AiReplyJob, Omni::CommentRuleSendJob])
    end

    conversation = Omni::SocialComment.find_by!(external_comment_id: 'ai').conversation
    expect(conversation.messages.outgoing.map(&:content)).to eq(['Hello Hana Demo, details inside.'])
    expect(graph).to have_received(:reply_in_dm).once
  end

  it 'gives a second matching rule nothing: the oldest one answers' do
    make_rule(name: 'Later', private_message: 'Second')
    deliver
    send_queued

    expect(graph).to have_received(:reply_in_dm).once.with(hash_including(message: 'Hello Hana Demo, details inside.'))
  end

  it 'refuses buttons on Instagram and a link that is not https' do
    bad = Omni::CommentRule.new(account: workspace, name: 'B', channel_config_ids: [channel.id], private_message: 'x',
                                buttons: [{ 'title' => 'Open', 'url' => 'http://shop.example.test' }])
    expect(bad).not_to be_valid
    instagram = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'instagram_comments',
      attrs: { name: 'IG', tag: 'ig_rules', instagram_id: 'ig-1', page_access_token: 't', app_secret: 's' }
    )
    bad.assign_attributes(channel_config_ids: [instagram.id], buttons: [{ 'title' => 'Open', 'url' => 'https://shop.example.test' }])
    expect(bad).not_to be_valid
    expect(bad.errors[:buttons]).to be_present
  end

  it 'does not take a channel of another workspace' do
    other = Account.create!(name: 'Other Rules Demo')
    foreign = Omni::CommentRule.new(account: other, name: 'X', channel_config_ids: [channel.id], private_message: 'x')
    expect(foreign).not_to be_valid
  end
end
