class Channels::Whatsapp::HealthSyncJob < ApplicationJob
  queue_as :low

  def perform(whatsapp_channel)
    Whatsapp::HealthService.new(whatsapp_channel).sync_health_status!
  rescue Whatsapp::HealthService::ApiError => e
    Omni::WhatsappTokenAlert.call(whatsapp_channel) if e.authorization_error?
  rescue ArgumentError
    nil
  end
end
