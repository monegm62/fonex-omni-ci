# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::WidgetSecurity do
  describe '.domain_allowed?' do
    it 'allows any origin when allowed_domains is blank' do
      expect(described_class.domain_allowed?('', 'https://any-site.example')).to be(true)
    end

    it 'enforces exact hosts and wildcard subdomains when configured' do
      allowed = "shop.demo.local\n*.storefront.demo"
      expect(described_class.domain_allowed?(allowed, 'https://shop.demo.local/checkout')).to be(true)
      expect(described_class.domain_allowed?(allowed, 'https://app.storefront.demo')).to be(true)
      expect(described_class.domain_allowed?(allowed, 'https://storefront.demo')).to be(true)
      expect(described_class.domain_allowed?(allowed, 'https://evil.example')).to be(false)
      expect(described_class.domain_allowed?(allowed, '')).to be(false)
    end
  end

  describe '.valid_hmac?' do
    it 'validates SHA-256 HMAC signatures securely' do
      token = 'secret-hmac-key'
      sig = OpenSSL::HMAC.hexdigest('SHA256', token, 'cust-42')
      expect(described_class.valid_hmac?(hmac_token: token, identifier: 'cust-42', identifier_hash: sig)).to be(true)
      expect(described_class.valid_hmac?(hmac_token: token, identifier: 'cust-42', identifier_hash: 'deadbeef')).to be(false)
    end
  end

  describe 'visitor JWT tokens' do
    it 'issues and verifies tokens scoped to website_token' do
      jwt = described_class.issue_visitor_token(website_token: 'wt-1', source_id: 'src-99', contact_id: 7)
      claims = described_class.verify_visitor_token(jwt, expected_website_token: 'wt-1')
      expect(claims).to eq({ source_id: 'src-99', contact_id: 7, website_token: 'wt-1' })

      wrong_site = described_class.verify_visitor_token(jwt, expected_website_token: 'wt-2')
      expect(wrong_site).to be_nil
    end
  end
end
