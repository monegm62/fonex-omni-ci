# frozen_string_literal: true

module Omni
  # Retries downloading a WhatsApp Cloud media attachment that failed during webhook intake
  # (Phase 11 C3). Meta retains incoming webhook media IDs for 7 days; past that window the
  # attachment is marked expired and no further download is attempted.
  class MissingAttachmentRetryService
    KEY = 'omni_missing_attachment'
    # Meta WhatsApp Cloud API incoming webhook media ID retention period.
    MEDIA_RETENTION = 7.days
    LOCK_TTL = 120

    def self.call(message)
      new(message).call
    end

    def self.on_token_renewed(channel)
      channel.reauthorized! if channel.respond_to?(:reauthorized!)
      Omni::RetryChannelMissingAttachmentsJob.perform_later(channel.inbox.id) if channel.inbox.present?
    end

    def self.expired?(missing_hash, fallback_time: nil)
      return true if missing_hash['reason'] == 'expired'

      ts = parse_time(missing_hash['created_at']) || fallback_time
      return false if ts.blank?

      ts < MEDIA_RETENTION.ago
    end

    def self.sanitize_for_api(content_attributes, message_created_at: nil)
      attrs = (content_attributes || {}).deep_dup
      missing = attrs[KEY]
      return attrs unless missing.is_a?(Hash)

      is_expired = expired?(missing, fallback_time: message_created_at)
      attrs[KEY] = {
        'type' => missing['type'].to_s.presence || 'file',
        'reason' => is_expired ? 'expired' : (missing['reason'].to_s.presence || 'download_failed'),
        'expired' => is_expired,
        'created_at' => missing['created_at']
      }.compact
      attrs
    end

    def self.parse_time(value)
      return nil if value.blank?

      Time.zone.parse(value.to_s)
    rescue ArgumentError
      nil
    end

    def initialize(message)
      @message = message
    end

    def call
      missing = missing_data
      return :no_missing_attachment unless missing

      lock_key = "omni:missing_attachment:retry:#{@message.id}"
      return :locked unless ::Redis::Alfred.set(lock_key, '1', nx: true, ex: LOCK_TTL)

      begin
        retry_locked(missing)
      ensure
        ::Redis::Alfred.delete(lock_key)
      end
    end

    private

    def retry_locked(missing)
      return clear_missing_only if @message.attachments.exists?
      return mark_expired(missing) if self.class.expired?(missing, fallback_time: @message.created_at)

      channel = @message.inbox&.channel
      return :unsupported_channel unless channel.is_a?(Channel::Whatsapp)

      media_id = missing['media_id'].to_s
      return mark_expired(missing) if media_id.blank?

      fetch_and_attach(channel, media_id, missing)
    end

    def fetch_and_attach(channel, media_id, missing)
      url_response = HTTParty.get(channel.media_url(media_id), headers: channel.api_headers)
      if url_response.unauthorized?
        channel.authorization_error!
        Omni::WhatsappTokenAlert.call(channel) if defined?(Omni::WhatsappTokenAlert)
        return :unauthorized
      end
      return mark_expired(missing) if [404, 410].include?(url_response.code)
      return :download_failed unless url_response.success?

      media_url = url_response.parsed_response.is_a?(Hash) ? url_response.parsed_response['url'] : nil
      return :download_failed if media_url.blank?

      downloaded = Down.download(media_url, headers: channel.api_headers)
      attach_and_clear!(downloaded, missing)
    rescue Down::Error, HTTParty::Error, SocketError, Timeout::Error,
           Errno::ECONNREFUSED, Errno::ECONNRESET, OpenSSL::SSL::SSLError => e
      Rails.logger.warn("[Omni::MissingAttachmentRetryService] message=#{@message.id} download error: #{e.class}")
      :download_failed
    end

    def attach_and_clear!(downloaded, missing)
      attached = false
      file_type = missing['type'].to_s.presence || 'file'
      filename = missing['filename'].presence || downloaded.original_filename || "attachment-#{@message.id}"

      @message.with_lock do
        if @message.attachments.exists?
          clear_missing_attr!
          next
        end

        @message.attachments.create!(
          account_id: @message.account_id,
          file_type: file_type,
          file: {
            io: downloaded,
            filename: filename,
            content_type: downloaded.content_type
          }
        )
        clear_missing_attr!
        attached = true
      end

      Omni::VoiceTranscription.start!(@message.reload) if attached && file_type == 'audio'
      attached ? :attached : :already_attached
    ensure
      downloaded&.close if downloaded.respond_to?(:close) && !downloaded.closed?
    end

    def clear_missing_only
      @message.with_lock { clear_missing_attr! }
      :already_attached
    end

    def clear_missing_attr!
      attrs = (@message.content_attributes || {}).except(KEY)
      @message.update!(content_attributes: attrs)
    end

    def mark_expired(missing)
      @message.with_lock do
        updated = missing.merge('reason' => 'expired')
        @message.update!(content_attributes: (@message.content_attributes || {}).merge(KEY => updated))
      end
      :expired
    end

    def missing_data
      data = (@message.content_attributes || {})[KEY]
      data.is_a?(Hash) ? data.stringify_keys : nil
    end
  end
end
