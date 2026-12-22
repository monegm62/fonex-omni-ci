# https://docs.360dialog.com/whatsapp-api/whatsapp-api/media
# https://developers.facebook.com/docs/whatsapp/api/media/

class Whatsapp::IncomingMessageWhatsappCloudService < Whatsapp::IncomingMessageBaseService
  def perform
    values = extract_change_values
    return super if values.size <= 1

    values.each do |value|
      @processed_params = value
      remove_instance_variable(:@messages_data) if instance_variable_defined?(:@messages_data)
      super
    end
  end

  private

  def extract_change_values
    Array(params[:entry]).flat_map do |entry|
      entry_h = entry.respond_to?(:with_indifferent_access) ? entry.with_indifferent_access : {}
      Array(entry_h[:changes]).filter_map do |change|
        change_h = change.respond_to?(:with_indifferent_access) ? change.with_indifferent_access : {}
        change_h[:value]
      end
    end
  end

  def processed_params
    @processed_params ||= params[:entry].try(:first).try(:[], 'changes').try(:first).try(:[], 'value')
  end

  def download_attachment_file(attachment_payload)
    url_response = HTTParty.get(
      inbox.channel.media_url(attachment_payload[:id]),
      headers: inbox.channel.api_headers
    )

    # This url response will be failure if the access token has expired.
    inbox.channel.authorization_error! if url_response.unauthorized?

    return unless url_response.success?

    downloaded_file = Down.download(url_response.parsed_response['url'], headers: inbox.channel.api_headers)
    # WhatsApp Cloud sends the original filename in the payload; preserve it so accented
    # names keep their correct extension instead of relying on the mangled remote metadata.
    filename = attachment_payload[:filename]
    downloaded_file.define_singleton_method(:original_filename) { filename } if filename.present?
    downloaded_file
  end
end
