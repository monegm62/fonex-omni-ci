# frozen_string_literal: true

module Omni
  module ConversationAdReferralConcern
    extend ActiveSupport::Concern

    included do
      has_one :omni_ad_referral, class_name: 'Omni::AdReferral', dependent: nil, inverse_of: :conversation
    end
  end
end
