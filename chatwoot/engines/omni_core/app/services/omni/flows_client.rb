# frozen_string_literal: true

require 'json'
require 'net/http'
require 'timeout'
require 'uri'

module Omni
  # omni-core's calls to omni-flows (docs/phase-8-wire-contract.md), signed with the flows secret.
  # One attempt, 2 seconds in all: a retry could run a message twice.
  class FlowsClient
    class Error < StandardError; end

    DEADLINE = 2

    def initialize(base_url: ENV.fetch('OMNI_FLOWS_URL', 'http://omni-flows:8002'))
      @base_url = base_url.chomp('/')
    end

    # => { 'status' => 'handled', 'run_id' => ... } or { 'status' => 'not_handled' }
    def dispatch(account_id:, body:)
      answer = JSON.parse(post('/internal/v1/dispatch', account_id, body).body.to_s)
      raise Error, 'omni-flows returned no dispatch status' unless answer.is_a?(Hash) && %w[handled not_handled].include?(answer['status'])

      answer
    rescue JSON::ParserError
      raise Error, 'omni-flows returned invalid JSON'
    end

    def event(account_id:, body:)
      post('/internal/v1/events', account_id, body)
      true
    end

    private

    def post(path, account_id, body)
      uri = URI.parse("#{@base_url}#{path}")
      request = Net::HTTP::Post.new(uri)
      request['Authorization'] = "Bearer #{token(account_id)}"
      request['Content-Type'] = 'application/json'
      request.body = body.merge(account_id: account_id).to_json
      response = Timeout.timeout(DEADLINE) do
        Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https', max_retries: 0,
                                            open_timeout: DEADLINE, read_timeout: DEADLINE) { |http| http.request(request) }
      end
      raise Error, "omni-flows HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

      response
    rescue Omni::ServiceToken::Error, SocketError, SystemCallError, Timeout::Error, IOError, OpenSSL::SSL::SSLError => e
      raise Error, "omni-flows unreachable: #{e.class}"
    end

    def token(account_id)
      Omni::ServiceToken.issue(audience: 'omni-flows', account_id: account_id, secret: Omni::ServiceToken.secret_for('omni-flows'))
    end
  end
end
