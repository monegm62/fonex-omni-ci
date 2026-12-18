# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::MetaCommentsWebhookService do
  let!(:workspace) { Account.create!(name: 'Acme Demo') }
  let(:provisioner) { Omni::ChannelProvisioner.new(account: workspace) }

  it 'validates X-Hub-Signature-256 against app_secret' do
    body = '{"object":"page"}'
    sig = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', 'meta-secret-1', body)}"
    expect(described_class.valid_signature?(raw_body: body, signature_header: sig, app_secret: 'meta-secret-1')).to be(true)
    expect(described_class.valid_signature?(raw_body: body, signature_header: 'sha256=bad', app_secret: 'meta-secret-1')).to be(false)
  end

  it 'extracts Facebook feed and Instagram comments events and ingests idempotently into Chatwoot API inbox' do
    fb_cfg = provisioner.create!(
      kind: 'facebook_comments',
      attrs: {
        name: 'Acme FB Comments',
        tag: 'acme_fb_comments',
        page_id: 'pg-100',
        page_access_token: 'fb-tok-1234',
        app_secret: 'fb-secret-1'
      }
    )

    fb_payload = {
      'object' => 'page',
      'entry' => [
        {
          'id' => 'pg-100',
          'changes' => [
            {
              'field' => 'feed',
              'value' => {
                'item' => 'comment',
                'verb' => 'add',
                'post_id' => 'pg-100_post-1',
                'comment_id' => 'fb-cmt-1',
                'from' => { 'id' => 'usr-55', 'name' => 'Samir Demo' },
                'message' => 'Is this available in blue?'
              }
            }
          ]
        }
      ]
    }

    events = described_class.extract_events(fb_payload)
    expect(events.length).to eq(1)

    service = described_class.new
    first = service.ingest!(channel_config: fb_cfg, event: events.first)
    second = service.ingest!(channel_config: fb_cfg, event: events.first)

    expect(second.id).to eq(first.id)
    expect(first.platform).to eq('facebook')
    expect(first.conversation.inbox_id).to eq(fb_cfg.inbox_id)
    expect(first.message.content).to eq('Is this available in blue?')

    ig_payload = {
      'object' => 'instagram',
      'entry' => [
        {
          'id' => 'ig-200',
          'changes' => [
            {
              'field' => 'comments',
              'value' => {
                'id' => 'ig-cmt-9',
                'media' => { 'id' => 'media-77' },
                'from' => { 'id' => 'ig-u-2', 'username' => 'nora_demo' },
                'text' => 'Price please?'
              }
            }
          ]
        }
      ]
    }
    ig_events = described_class.extract_events(ig_payload)
    expect(ig_events.first[:channel_kind]).to eq('instagram_comments')
    expect(ig_events.first[:commenter_name]).to eq('nora_demo')
  end

  # Field feedback A6: a photo comment has no text and used to arrive empty.
  it 'keeps the photo of a Facebook comment as an attachment' do
    fb_cfg = provisioner.create!(
      kind: 'facebook_comments',
      attrs: { name: 'Acme FB Photos', tag: 'acme_fb_photos', page_id: 'pg-200',
               page_access_token: 'fb-tok-2222', app_secret: 'fb-secret-2' }
    )
    change = lambda do |comment_id, extra|
      { 'field' => 'feed',
        'value' => { 'item' => 'comment', 'verb' => 'add', 'post_id' => 'pg-200_post-9',
                     'comment_id' => comment_id, 'from' => { 'id' => 'usr-77', 'name' => 'Photo Sender' } }.merge(extra) }
    end
    payload = { 'object' => 'page', 'entry' => [{ 'id' => 'pg-200', 'changes' => [
      change.call('fb-photo-1', 'photo' => 'https://scontent.xx.fbcdn.net/v/shot.jpg'),
      change.call('fb-bad-1', 'photo' => 'javascript:alert(1)'),
      change.call('fb-bad-2', 'photo' => 'https://evil.example.test/fbcdn.net/x.jpg')
    ] }] }

    events = described_class.extract_events(payload)
    expect(events.first[:media]).to eq(file_type: :image, url: 'https://scontent.xx.fbcdn.net/v/shot.jpg')
    expect(events[1][:media]).to be_nil
    expect(events.last[:media]).to be_nil

    service = described_class.new
    service.ingest!(channel_config: fb_cfg, event: events.first)
    service.ingest!(channel_config: fb_cfg, event: events[1])
    photo = Message.find_by!(source_id: 'fb-photo-1')
    expect(photo.content).to be_nil
    expect(photo.attachments.map { |a| [a.file_type, a.external_url] }).to eq([['image', 'https://scontent.xx.fbcdn.net/v/shot.jpg']])
    expect(Message.find_by!(source_id: 'fb-bad-1').content).to eq('[Comment]')
  end
end
