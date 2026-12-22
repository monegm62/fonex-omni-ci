# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # omni-ai reads a voice note's audio and writes its transcript back
      # (Phase 7 voice add-on), only for the token's workspace.
      class VoiceNotesController < BaseController
        before_action :load_message

        def audio
          attachment = Omni::VoiceTranscription.voice_attachment(@message)
          return render(json: { error: 'not_found' }, status: :not_found) unless attachment&.file&.attached?

          blob = attachment.file.blob
          if blob.byte_size > Omni::VoiceTranscription::MAX_AUDIO_BYTES
            return render(json: { error: 'too_large' }, status: :payload_too_large)
          end

          send_data blob.download, type: blob.content_type.presence || 'audio/ogg', disposition: 'attachment', filename: blob.filename.to_s
        rescue ActiveStorage::FileNotFoundError
          # The file may still be uploading right after the message was saved: omni-ai retries.
          render json: { error: 'not_found' }, status: :not_found
        end

        def transcript
          return render(json: { error: 'not_requested' }, status: :conflict) if Omni::VoiceTranscription.transcript(@message).nil?

          attrs = transcript_attrs
          return render(json: { error: 'invalid' }, status: :unprocessable_entity) unless attrs

          Omni::VoiceTranscription.finalize!(@message, attrs)
          render json: { ok: true }
        end

        private

        def load_message
          @message = ::Message.where(account_id: service_account_id).find(params[:message_id])
        end

        def transcript_attrs
          status = params[:status].to_s
          return unless Omni::VoiceTranscription::FINAL_STATUSES.include?(status)
          return unless valid_engine? && params[:fallback].to_s.length <= 40

          attrs = { status: status, engine: params[:engine].presence, fallback: params[:fallback].presence,
                    duration_seconds: duration }
          status == 'done' ? done_attrs(attrs) : failed_attrs(attrs)
        end

        def done_attrs(attrs)
          text = params[:transcript_text].to_s.strip
          return if text.empty? || text.length > Omni::VoiceTranscription::MAX_TEXT_CHARS

          attrs.merge(text: text, reason: nil)
        end

        def failed_attrs(attrs)
          reason = params[:reason].to_s
          return unless Omni::VoiceTranscription::REASONS.include?(reason)

          attrs.merge(reason: reason)
        end

        def valid_engine?
          params[:engine].blank? || Omni::VoiceTranscription::ENGINES.include?(params[:engine].to_s)
        end

        def duration
          value = Integer(params[:duration_seconds].to_s, exception: false)
          value&.clamp(0, 86_400)
        end
      end
    end
  end
end
