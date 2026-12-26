# frozen_string_literal: true

module Omni
  # Q2/Q3 workspace AI settings (web search allow-list validation) kept out of
  # WorkspaceSetting to match the BusinessInfo/Campaign concern pattern.
  module WorkspaceQualitySettingsConcern
    extend ActiveSupport::Concern

    DOMAIN_REGEX = /\A[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\z/
    MAX_WEB_SEARCH_DOMAINS = 100

    included do
      validate :validate_web_search_allowed_domains
    end

    def resolved_web_search_allowed_domains
      return [] unless has_attribute?(:web_search_allowed_domains)

      Array(self[:web_search_allowed_domains]).filter_map { |d| d.to_s.strip.downcase.presence }.uniq
    end

    private

    def validate_web_search_allowed_domains
      return unless has_attribute?(:web_search_allowed_domains)

      domains = self[:web_search_allowed_domains]
      return errors.add(:web_search_allowed_domains, 'must be a list of domain names') unless domains.is_a?(Array)
      if domains.length > MAX_WEB_SEARCH_DOMAINS
        return errors.add(:web_search_allowed_domains, "cannot exceed #{MAX_WEB_SEARCH_DOMAINS} domains")
      end

      invalid = domains.reject { |d| d.is_a?(String) && DOMAIN_REGEX.match?(d) }
      errors.add(:web_search_allowed_domains, "contains invalid domains: #{invalid.join(', ')}") if invalid.any?
    end
  end
end
