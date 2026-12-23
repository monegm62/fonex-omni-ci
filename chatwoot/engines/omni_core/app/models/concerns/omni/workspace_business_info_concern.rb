# frozen_string_literal: true

module Omni
  # Business profile, logo attachment, and working-hours helpers included in
  # Omni::WorkspaceSetting (Phase 11 P11.3).
  module WorkspaceBusinessInfoConcern
    extend ActiveSupport::Concern

    BUSINESS_PROFILE_KEYS = %w[
      business_name
      website
      phone
      phone_country
      country
      address
      instagram
      facebook
      x_twitter
      whatsapp
    ].freeze

    included do
      has_one_attached :business_logo
    end

    def resolved_business_profile
      stored = has_attribute?(:business_profile) && business_profile.is_a?(Hash) ? business_profile : {}
      BUSINESS_PROFILE_KEYS.index_with { |key| stored[key] }
    end

    def resolved_work_availability
      has_attribute?(:work_availability) ? work_availability : nil
    end
  end
end
