# frozen_string_literal: true

module Omni
  # A write of the public API that is done, by its Idempotency-Key. It keeps which record came out,
  # never the answer itself: that holds personal data.
  class ApiRequest < ApplicationRecord
    self.table_name = 'omni.api_requests'

    KEEP_FOR = 24.hours

    belongs_to :api_key, class_name: 'Omni::ApiKey', inverse_of: :requests
  end
end
