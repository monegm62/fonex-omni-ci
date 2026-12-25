# frozen_string_literal: true

module Omni
  # Redis was away when a company changed state: drop the old cached value once it is back.
  class CompanyStateCacheJob < ApplicationJob
    queue_as :high
    retry_on Redis::BaseError, wait: 30.seconds, attempts: 20

    def perform(account_id)
      account = ::Account.find_by(id: account_id)
      Redis::Alfred.delete("omni:company_state:#{account_id}") if account
    end
  end
end
