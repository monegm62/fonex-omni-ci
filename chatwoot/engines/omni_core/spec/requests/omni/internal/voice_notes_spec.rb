# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 7 voice add-on: omni-ai reads a voice note's audio and writes its
# transcript back, only for the workspace named in its service token.
RSpec.describe 'Omni internal API — voice notes', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Voice API') }
  let!(:other_workspace) { Account.create!(name: 'Other Voice API') }
  let(:secret) { 'internal-voice-notes-spec-secret' }
  let!(:inbox) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Voice API Web', tag: 'voice_api' }).inbox
  end
  let!(:message) do
    contact = Contact.create!(account: workspace, name: 'Voice Fake')
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    conversation = Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
    msg = conversation.messages.new(account: workspace, inbox: inbox, message_type: :incoming, sender: contact)
    msg.attachments.new(account_id: workspace.id, file_type: :audio,
                        file: { io: StringIO.new('OggS-fake-voice'), filename: 'voice.ogg', content_type: 'audio/ogg' })
    msg.save!
    msg
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: secret, OMNI_AI_ENABLED: 'false') { example.run }
  end

  def service_headers(account_id, issuer: 'omni-ai')
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core',
                                                            account_id: account_id, secret: secret)}" }
  end

  def put_transcript(account_id: workspace.id, id: message.id, **body)
    put "/api/omni/internal/v1/voice_notes/#{id}/transcript", params: body, headers: service_headers(account_id), as: :json
  end

  describe 'GET audio' do
    it 'sends the voice note bytes with their type' do
      get "/api/omni/internal/v1/voice_notes/#{message.id}/audio", headers: service_headers(workspace.id)
      expect(response).to have_http_status(:ok)
      expect(response.body).to eq('OggS-fake-voice')
      expect(response.media_type).to eq('audio/ogg')
    end

    it 'refuses another workspace, a missing token and a file over 25 MB' do
      get "/api/omni/internal/v1/voice_notes/#{message.id}/audio", headers: service_headers(other_workspace.id)
      expect(response).to have_http_status(:not_found)
      get "/api/omni/internal/v1/voice_notes/#{message.id}/audio"
      expect(response).to have_http_status(:unauthorized)

      message.attachments.first.file.blob.update_column(:byte_size, 26.megabytes)
      get "/api/omni/internal/v1/voice_notes/#{message.id}/audio", headers: service_headers(workspace.id)
      expect(response).to have_http_status(:payload_too_large)
    end
  end

  describe 'PUT transcript' do
    before { Omni::VoiceTranscription.mark!(message, status: 'pending', attachment_id: message.attachments.first.id) }

    it 'stores a done transcript with the message' do
      put_transcript(status: 'done', transcript_text: 'عايز أرجّع الأوردر', engine: 'local', fallback: 'mask_personal_data',
                     duration_seconds: 12)
      expect(response).to have_http_status(:ok)
      message.reload
      expect(message.content).to eq('عايز أرجّع الأوردر')
      expect(message.content_attributes['omni_transcript']).to include(
        'status' => 'done', 'engine' => 'local', 'fallback' => 'mask_personal_data', 'duration_seconds' => 12
      )
    end

    it 'stores a failure with its reason' do
      put_transcript(status: 'failed', reason: 'too_long', engine: nil)
      expect(response).to have_http_status(:ok)
      expect(message.reload.content_attributes['omni_transcript']).to include('status' => 'failed', 'reason' => 'too_long')
    end

    it 'keeps the transcript out of the request log parameters' do
      put_transcript(status: 'done', transcript_text: 'private words')
      expect(request.filtered_parameters['transcript_text']).to eq('[FILTERED]')
    end

    it 'refuses invalid bodies' do
      put_transcript(status: 'pending')
      expect(response).to have_http_status(:unprocessable_entity)
      put_transcript(status: 'done', transcript_text: '')
      expect(response).to have_http_status(:unprocessable_entity)
      put_transcript(status: 'failed', reason: 'because')
      expect(response).to have_http_status(:unprocessable_entity)
      put_transcript(status: 'done', transcript_text: 'x' * 20_001)
      expect(response).to have_http_status(:unprocessable_entity)
    end

    it 'refuses another workspace and a message that never asked for a transcript' do
      put_transcript(status: 'done', transcript_text: 'x', account_id: other_workspace.id)
      expect(response).to have_http_status(:not_found)

      message.update!(content_attributes: {})
      put_transcript(status: 'done', transcript_text: 'x')
      expect(response).to have_http_status(:conflict)
    end

    it 'refuses a token not issued by omni-ai' do
      put "/api/omni/internal/v1/voice_notes/#{message.id}/transcript",
          params: { status: 'done', transcript_text: 'x' }, headers: service_headers(workspace.id, issuer: 'omni-core'), as: :json
      expect(response).to have_http_status(:unauthorized)
    end
  end
end
