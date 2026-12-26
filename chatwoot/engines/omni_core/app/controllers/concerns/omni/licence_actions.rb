# frozen_string_literal: true

module Omni
  # The owner's two requests for the licence of the installation.
  module LicenceActions
    extend ActiveSupport::Concern

    included do
      rescue_from Omni::LicenceFile::Invalid do |e|
        render json: { error: e.code, message: e.message }, status: :unprocessable_entity
      end
    end

    def show_licence
      installation = Omni::Installation.current
      render json: { licence: Omni::InstallationLicence.fresh(installation).details(installation) }
    end

    def update_licence
      Omni::InstallationLicence.upload!(params[:licence], actor: current_omni_user, request: request)
      show_licence
    end
  end
end
