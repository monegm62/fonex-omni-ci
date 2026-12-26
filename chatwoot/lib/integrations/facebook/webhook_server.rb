class Integrations::Facebook::WebhookServer < Facebook::Messenger::Server
  private

  # Fonex Omni: Omni::MetaWebhookIntake checks the SHA-256 signature and hands every event on by
  # itself, where the gem stops with an error at the first one it does not know.
  def receive
    intake = Omni::MetaWebhookIntake.new(raw_body: body, signature: @request.env['HTTP_X_HUB_SIGNATURE_256'])
    return respond_with_error(Facebook::Messenger::BadRequestError.new('Error checking message integrity')) if intake.refused?

    intake.call
  rescue JSON::ParserError
    respond_with_error(Facebook::Messenger::BadRequestError.new('Error parsing request body format'))
  end
end
