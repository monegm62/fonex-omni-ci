# frozen_string_literal: true

require 'rails_helper'

RSpec.describe Omni::MissingAttachmentRetryService, type: :service do
  let(:account) { create(:account) }
  let(:channel) do
    create(
      :channel_whatsapp,
      account: account,
      provider: 'whatsapp_cloud',
      provider_config: { 'phone_number_id' => '123456', 'api_key' => 'valid-token', 'business_account_id' => '789' },
      validate_provider_config: false,
      sync_templates: false
    )
  end
  let(:inbox) { channel.inbox }
  let(:contact) { create(:contact, account: account) }
  let(:contact_inbox) { create(:contact_inbox, contact: contact, inbox: inbox) }
  let(:conversation) { create(:conversation, account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox) }

  describe '.sanitize_for_api' do
    it 'strips media_id and computes expired flag based on 7-day Meta retention' do
      fresh = described_class.sanitize_for_api(
        {
          'omni_missing_attachment' => {
            'type' => 'audio',
            'media_id' => 'secret-media-id-123',
            'reason' => 'token_expired',
            'created_at' => 1.day.ago.iso8601
          }
        }
      )
      expect(fresh['omni_missing_attachment']).not_to have_key('media_id')
      expect(fresh['omni_missing_attachment']['type']).to eq('audio')
      expect(fresh['omni_missing_attachment']['expired']).to be(false)

      old = described_class.sanitize_for_api(
        {
          'omni_missing_attachment' => {
            'type' => 'image',
            'media_id' => 'secret-media-id-456',
            'reason' => 'token_expired',
            'created_at' => 8.days.ago.iso8601
          }
        }
      )
      expect(old['omni_missing_attachment']).not_to have_key('media_id')
      expect(old['omni_missing_attachment']['expired']).to be(true)
      expect(old['omni_missing_attachment']['reason']).to eq('expired')
    end
  end

  describe '#call' do
    it 'downloads and attaches a missing audio note and starts voice transcription' do
      message = create(
        :message,
        account: account,
        inbox: inbox,
        conversation: conversation,
        message_type: :incoming,
        content: nil,
        content_attributes: {
          'omni_missing_attachment' => {
            'type' => 'audio',
            'media_id' => 'media-voice-1',
            'reason' => 'token_expired',
            'created_at' => 1.hour.ago.iso8601
          }
        }
      )

      url_resp = instance_double(HTTParty::Response, unauthorized?: false, code: 200, success?: true,
                                                     parsed_response: { 'url' => 'https://media.example.test/voice.ogg' })
      allow(HTTParty).to receive(:get).and_return(url_resp)

      tmp = Tempfile.new(['voice', '.ogg'])
      tmp.binmode
      tmp.write('OggS-fake-audio')
      tmp.rewind
      tmp.define_singleton_method(:original_filename) { 'voice.ogg' }
      tmp.define_singleton_method(:content_type) { 'audio/ogg' }
      allow(Down).to receive(:download).and_return(tmp)
      allow(Omni::VoiceTranscription).to receive(:start!)

      result = described_class.call(message)
      expect(result).to eq(:attached)
      message.reload
      expect(message.attachments.count).to eq(1)
      expect(message.attachments.first.file_type).to eq('audio')
      expect(message.content_attributes).not_to have_key('omni_missing_attachment')
      expect(Omni::VoiceTranscription).to have_received(:start!).with(message)

      # Calling again does not duplicate the attachment
      expect(described_class.call(message)).to eq(:no_missing_attachment)
      expect(message.attachments.count).to eq(1)
    ensure
      tmp&.unlink
    end

    it 'marks attachments older than 7 days as expired without calling Meta' do
      message = create(
        :message,
        account: account,
        inbox: inbox,
        conversation: conversation,
        message_type: :incoming,
        content: nil,
        content_attributes: {
          'omni_missing_attachment' => {
            'type' => 'image',
            'media_id' => 'media-old-1',
            'reason' => 'token_expired',
            'created_at' => 8.days.ago.iso8601
          }
        }
      )

      expect(HTTParty).not_to receive(:get)
      expect(described_class.call(message)).to eq(:expired)
      expect(message.reload.content_attributes.dig('omni_missing_attachment', 'reason')).to eq('expired')
    end

    it 'returns :download_failed instead of raising on Down network errors (H6)' do
      message = create(
        :message,
        account: account,
        inbox: inbox,
        conversation: conversation,
        message_type: :incoming,
        content: nil,
        content_attributes: {
          'omni_missing_attachment' => {
            'type' => 'image',
            'media_id' => 'media-net-err',
            'reason' => 'download_failed',
            'created_at' => 1.hour.ago.iso8601
          }
        }
      )

      url_resp = instance_double(HTTParty::Response, unauthorized?: false, code: 200, success?: true,
                                                     parsed_response: { 'url' => 'https://media.example.test/p.jpg' })
      allow(HTTParty).to receive(:get).and_return(url_resp)
      allow(Down).to receive(:download).and_raise(Down::ConnectionError, 'reset by peer')

      expect(described_class.call(message)).to eq(:download_failed)
      expect(message.reload.attachments.count).to eq(0)
    end
  end

  describe Omni::RetryChannelMissingAttachmentsJob do
    it 'fetches both missing voice note and photo on real json column and transcribes voice (H6)' do
      voice_msg = create(
        :message,
        account: account,
        inbox: inbox,
        conversation: conversation,
        message_type: :incoming,
        content: nil,
        content_attributes: {
          'omni_missing_attachment' => {
            'type' => 'audio',
            'media_id' => 'media-job-voice',
            'reason' => 'token_expired',
            'created_at' => 2.hours.ago.iso8601
          }
        }
      )
      photo_msg = create(
        :message,
        account: account,
        inbox: inbox,
        conversation: conversation,
        message_type: :incoming,
        content: nil,
        content_attributes: {
          'omni_missing_attachment' => {
            'type' => 'image',
            'media_id' => 'media-job-photo',
            'reason' => 'token_expired',
            'created_at' => 1.hour.ago.iso8601
          }
        }
      )

      url_resp = instance_double(HTTParty::Response, unauthorized?: false, code: 200, success?: true,
                                                     parsed_response: { 'url' => 'https://media.example.test/file' })
      allow(HTTParty).to receive(:get).and_return(url_resp)

      tmps = []
      allow(Down).to receive(:download) do
        t = Tempfile.new(['retry', '.bin'])
        t.binmode
        t.write('fake-media-bytes')
        t.rewind
        t.define_singleton_method(:original_filename) { 'file.bin' }
        t.define_singleton_method(:content_type) { 'application/octet-stream' }
        tmps << t
        t
      end
      allow(Omni::VoiceTranscription).to receive(:start!)

      described_class.perform_now(inbox.id)

      voice_msg.reload
      photo_msg.reload
      expect(voice_msg.attachments.count).to eq(1)
      expect(photo_msg.attachments.count).to eq(1)
      expect(voice_msg.content_attributes).not_to have_key('omni_missing_attachment')
      expect(photo_msg.content_attributes).not_to have_key('omni_missing_attachment')
      expect(Omni::VoiceTranscription).to have_received(:start!).with(voice_msg).once
      expect(Omni::VoiceTranscription).not_to have_received(:start!).with(photo_msg)
    ensure
      tmps&.each(&:unlink)
    end
  end

  describe 'Reauthorizable without SMTP' do
    it 'skips enqueuing channel reauthorization mail when SMTP address is blank' do
      allow(ActionMailer::Base).to receive(:delivery_method).and_return(:smtp)
      allow(ActionMailer::Base).to receive(:smtp_settings).and_return({ address: '' })
      expect(AdministratorNotifications::ChannelNotificationsMailer).not_to receive(:with)
      channel.send_channel_reauthorization_email(:whatsapp_disconnect)
    end
  end
end
