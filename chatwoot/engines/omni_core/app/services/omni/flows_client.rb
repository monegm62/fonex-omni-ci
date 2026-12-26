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
    # omni-flows answered that the thing asked for is not there.
    class NotFound < Error; end

    DEADLINE = 2
    # Export and erase of one person: nobody waits for it on a screen.
    PRIVACY_DEADLINE = 30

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

    # The conversation's runs, newest first. The caller has checked who may see the conversation.
    def runs(account_id:, conversation_id:)
      items = json(get("/internal/v1/conversations/#{conversation_id.to_i}/runs", account_id))['items']
      raise Error, 'omni-flows returned no runs' unless items.is_a?(Array)

      items
    end

    # One run of the conversation with a page of its steps; NotFound when it is of another.
    def run(account_id:, conversation_id:, run_id:, steps_page: nil)
      path = "/internal/v1/conversations/#{conversation_id.to_i}/runs/#{URI.encode_www_form_component(run_id)}"
      json(get(path, account_id, { steps_page: steps_page }.compact))
    end

    # Export and erase of one person (Omni::Privacy), as Omni::AiServiceClient does it.
    def export(account_id:, conversation_ids:, after: nil)
      page = json(post('/internal/v1/privacy/export', account_id, { conversation_ids: conversation_ids, after: after }.compact,
                       deadline: PRIVACY_DEADLINE))
      raise Error, 'omni-flows returned no export items' unless page['items'].is_a?(Array)

      page
    end

    def purge(account_id:, conversation_ids:, message_ids: [])
      json(post('/internal/v1/privacy/purge', account_id, { conversation_ids: conversation_ids, message_ids: message_ids },
                deadline: PRIVACY_DEADLINE))['done'] == true
    end

    private

    def json(response)
      answer = JSON.parse(response.body.to_s)
      raise Error, 'omni-flows returned invalid JSON' unless answer.is_a?(Hash)

      answer
    rescue JSON::ParserError
      raise Error, 'omni-flows returned invalid JSON'
    end

    def get(path, account_id, query = {})
      uri = URI.parse("#{@base_url}#{path}")
      uri.query = URI.encode_www_form(query.merge(account_id: account_id))
      send_request(uri, Net::HTTP::Get.new(uri), account_id)
    end

    def post(path, account_id, body, deadline: DEADLINE)
      uri = URI.parse("#{@base_url}#{path}")
      request = Net::HTTP::Post.new(uri)
      request['Content-Type'] = 'application/json'
      request.body = body.merge(account_id: account_id).to_json
      send_request(uri, request, account_id, deadline)
    end

    def send_request(uri, request, account_id, deadline = DEADLINE)
      request['Authorization'] = "Bearer #{token(account_id)}"
      response = Timeout.timeout(deadline) do
        Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https', max_retries: 0,
                                            open_timeout: DEADLINE, read_timeout: deadline) { |http| http.request(request) }
      end
      raise NotFound, 'omni-flows HTTP 404' if response.is_a?(Net::HTTPNotFound)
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
