class Integrations::Facebook::WebhookServer < Facebook::Messenger::Server
  private

  # Replaces the gem's SHA-1 check: Meta also signs every webhook with SHA-256.
  def check_integrity
    secret = app_secret_for(parsed_body.dig('entry', 0, 'id'))
    if secret.blank?
      Rails.logger.error('Rejected Facebook webhook: FB_APP_SECRET is not configured')
    else
      expected = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', secret, body)}"
      return if ActiveSupport::SecurityUtils.secure_compare(@request.env['HTTP_X_HUB_SIGNATURE_256'].to_s, expected)
    end

    raise Facebook::Messenger::BadRequestError, 'Error checking message integrity'
  end

  def app_secret_for(facebook_page_id)
    @app_secrets ||= {}
    return @app_secrets[facebook_page_id] if @app_secrets.key?(facebook_page_id)

    @app_secrets[facebook_page_id] = super
  end
end
