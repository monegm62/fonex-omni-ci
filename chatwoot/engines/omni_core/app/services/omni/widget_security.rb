# frozen_string_literal: true

require 'jwt'
require 'openssl'
require 'uri'

module Omni
  class WidgetSecurity
    VISITOR_TOKEN_TTL = 7.days

    class << self
      def parse_allowed_domains(raw)
        raw.to_s.split(/[\n,;]+/).map { |d| normalize_host(d) }.reject(&:blank?).uniq
      end

      def domain_allowed?(allowed_domains_raw, origin_or_referer)
        domains = parse_allowed_domains(allowed_domains_raw)
        return true if domains.empty?

        host = extract_host(origin_or_referer)
        return false if host.blank?

        domains.any? { |pattern| host_matches?(host, pattern) }
      end

      def valid_hmac?(hmac_token:, identifier:, identifier_hash:)
        return false if hmac_token.blank? || identifier.blank? || identifier_hash.blank?

        expected = OpenSSL::HMAC.hexdigest('SHA256', hmac_token.to_s, identifier.to_s)
        provided = identifier_hash.to_s.strip.downcase
        return false unless expected.bytesize == provided.bytesize

        ActiveSupport::SecurityUtils.secure_compare(expected, provided)
      end

      def issue_visitor_token(website_token:, source_id:, contact_id:)
        now = Time.now.to_i
        payload = {
          sub: source_id.to_s,
          cid: contact_id.to_i,
          wt: website_token.to_s,
          iat: now,
          exp: now + VISITOR_TOKEN_TTL.to_i
        }
        JWT.encode(payload, signing_secret(website_token), 'HS256')
      end

      def verify_visitor_token(token, expected_website_token:)
        return nil if token.blank? || expected_website_token.blank?

        payload, = JWT.decode(token, signing_secret(expected_website_token), true, { algorithms: ['HS256'] })
        return nil unless payload['wt'] == expected_website_token.to_s

        {
          source_id: payload['sub'].to_s,
          contact_id: payload['cid'].to_i,
          website_token: payload['wt'].to_s
        }
      rescue JWT::DecodeError
        nil
      end

      private

      def signing_secret(website_token)
        OpenSSL::HMAC.hexdigest('SHA256', Omni::SecretBox.signing_key, "widget_session:#{website_token}")
      end

      def normalize_host(entry)
        cleaned = entry.to_s.strip.downcase
        return '' if cleaned.empty?
        return cleaned if cleaned.start_with?('*.')

        uri = cleaned.include?('://') ? URI.parse(cleaned) : URI.parse("https://#{cleaned}")
        uri.host.to_s.downcase
      rescue URI::InvalidURIError
        ''
      end

      def extract_host(origin_or_referer)
        return '' if origin_or_referer.blank?

        URI.parse(origin_or_referer.to_s.strip).host.to_s.downcase
      rescue URI::InvalidURIError
        ''
      end

      def host_matches?(host, pattern)
        return host == pattern unless pattern.start_with?('*.')

        suffix = pattern.delete_prefix('*.')
        host == suffix || host.end_with?(".#{suffix}")
      end
    end
  end
end
