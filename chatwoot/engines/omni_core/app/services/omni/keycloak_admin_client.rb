# frozen_string_literal: true

require 'json'
require 'net/http'
require 'uri'

module Omni
  # The Keycloak Admin REST calls of invitations (find an account by e-mail, create one) and of an erase.
  # Uses the service account of the client `omni-backend` (roles manage-users and view-users of
  # realm-management). Never logs a body: one of them carries the person's password.
  class KeycloakAdminClient
    class Error < StandardError; end
    # 409: the account exists already.
    class Conflict < Error; end
    class NotFound < Error; end
    # The realm's password policy said no.
    class PasswordRejected < Error; end

    Account = Struct.new(:id, :email_verified, keyword_init: true)

    REQUIRED_SETTINGS = %w[OMNI_KEYCLOAK_ADMIN_URL OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET].freeze
    # Keycloak refuses a person's name with one of these.
    NAME_REFUSED = %r{[[:cntrl:]<>&"$%!#?§;*~/\\|^=\[\]{}()]}

    def self.missing_settings
      REQUIRED_SETTINGS.select { |name| ENV[name].blank? }
    end

    def find_by_email(email)
      found = parse(call(Net::HTTP::Get, 'users', query: { email: email, exact: true }), Array)
      account = found.find { |user| user['email'].to_s.casecmp?(email) }
      account && Account.new(id: account['id'].to_s, email_verified: account['emailVerified'] == true)
    end

    # One call creates the account with its password, so there is never an account without one.
    # Returns the new account's ID.
    def create_account!(email:, name:, password:, email_verified:, temporary: false)
      first_name, last_name = name.gsub(NAME_REFUSED, ' ').squish.split(' ', 2)
      response = call(Net::HTTP::Post, 'users', body: {
        username: email, email: email, emailVerified: email_verified, enabled: true, firstName: first_name, lastName: last_name,
        credentials: [{ type: 'password', value: password, temporary: temporary }]
      }.compact)
      response['Location'].to_s.split('/').last.presence || raise(Error, 'Keycloak gave no ID for the new account')
    end

    # Also signs the person out everywhere. An account that is already gone is as good as deleted.
    def delete_account!(id)
      # First, so that a 404 of a wrong address is an error and not "already gone".
      service_token
      begin
        call(Net::HTTP::Delete, "users/#{URI.encode_www_form_component(id)}")
      rescue NotFound
        nil
      end
    end

    private

    def call(http_method, path, query: nil, body: nil)
      uri = URI.parse("#{base_url}/admin/realms/#{realm}/#{path}")
      uri.query = URI.encode_www_form(query) if query
      request = http_method.new(uri)
      request['Authorization'] = "Bearer #{service_token}"
      if body
        request['Content-Type'] = 'application/json'
        request.body = body.to_json
      end
      check!(perform(uri, request), "#{request.method} #{path}")
    end

    def service_token
      @service_token ||= begin
        uri = URI.parse("#{base_url}/realms/#{realm}/protocol/openid-connect/token")
        request = Net::HTTP::Post.new(uri)
        request.set_form_data(grant_type: 'client_credentials', client_id: ENV.fetch('OMNI_KEYCLOAK_ADMIN_CLIENT_ID', 'omni-backend'),
                              client_secret: ENV.fetch('OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET'))
        parse(check!(perform(uri, request), 'POST token'), Hash).fetch('access_token')
      end
    end

    def perform(uri, request)
      Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https', open_timeout: 3, read_timeout: 10) do |http|
        http.request(request)
      end
    rescue IOError, SystemCallError, SocketError, Timeout::Error, OpenSSL::SSL::SSLError => e
      raise Error, "Keycloak did not answer: #{e.class}"
    end

    def check!(response, step)
      return response if response.is_a?(Net::HTTPSuccess)
      raise Conflict, "#{step}: 409" if response.is_a?(Net::HTTPConflict)
      raise NotFound, "#{step}: 404" if response.is_a?(Net::HTTPNotFound)
      raise PasswordRejected, "#{step}: 400" if response.is_a?(Net::HTTPBadRequest) && response.body.to_s.match?(/password/i)

      raise Error, "Keycloak answered #{response.code} to #{step}"
    end

    def parse(response, type)
      parsed = JSON.parse(response.body)
      parsed.is_a?(type) ? parsed : raise(Error, 'Keycloak gave an unexpected answer')
    rescue JSON::ParserError
      raise Error, 'Keycloak gave an unexpected answer'
    end

    def base_url
      ENV.fetch('OMNI_KEYCLOAK_ADMIN_URL').delete_suffix('/')
    end

    # The realm people sign in to: .../realms/<realm>
    def realm
      Omni::OidcConfig.issuer.split('/').last
    end
  end
end
