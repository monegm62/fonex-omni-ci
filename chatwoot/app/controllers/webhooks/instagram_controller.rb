class Webhooks::InstagramController < ActionController::API
  include MetaTokenVerifyConcern

  # Fonex Omni: Omni::MetaWebhookIntake checks the signature and hands on messages and comments alike.
  def events
    intake = Omni::MetaWebhookIntake.new(raw_body: request.raw_post, signature: request.headers[META_SIGNATURE_HEADER])
    return head :unauthorized if intake.refused?

    intake.call
    render json: :ok
  rescue JSON::ParserError
    head :bad_request
  end

  private

  def valid_token?(token)
    # Validates against both IG_VERIFY_TOKEN (Instagram channel via Facebook page) and
    # INSTAGRAM_VERIFY_TOKEN (Instagram channel via direct Instagram login)
    return false if token.blank?
    return true if Omni::ChannelConfig.meta_verify_token?(token)

    %w[IG_VERIFY_TOKEN INSTAGRAM_VERIFY_TOKEN].any? do |key|
      expected_token = GlobalConfigService.load(key, nil)
      expected_token.present? && ActiveSupport::SecurityUtils.secure_compare(token.to_s, expected_token.to_s)
    end
  end
end
