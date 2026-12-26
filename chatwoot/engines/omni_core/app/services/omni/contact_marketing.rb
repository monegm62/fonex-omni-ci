# frozen_string_literal: true

module Omni
  # Whether one contact gets marketing messages, for all of its numbers at once.
  class ContactMarketing
    def initialize(account:, contact:)
      @account = account
      @contact = contact
      @phones, @bsuids = Omni::ContactIdentities.new(account: account).marketing_hashes([contact])
    end

    def state
      { available: @phones.any? || @bsuids.any?, opted_out: opt_outs.exists? }
    end

    # A Meta "resume" removes user_preferences rows only, so a stop asked of a person becomes 'manual'.
    def stop!
      ActiveRecord::Base.transaction do
        opt_outs.where(source: 'user_preferences').find_each { |row| row.update!(source: 'manual') }
        @phones.each do |hmac|
          scope.create_with(source: 'manual').find_or_create_by!(phone_hmac: hmac)
          Omni::MarketingConsent.withdraw_for_phone!(account_id: @account.id, phone_hmac: hmac)
        end
        @bsuids.each { |hmac| scope.create_with(source: 'manual').find_or_create_by!(bsuid_hmac: hmac) }
      end
    end

    def allow!
      opt_outs.destroy_all
    end

    private

    def scope = Omni::CampaignOptOut.for_account(@account.id)
    def opt_outs = scope.where(phone_hmac: @phones).or(scope.where(bsuid_hmac: @bsuids))
  end
end
