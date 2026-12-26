# frozen_string_literal: true

require 'json'
require 'net/http'
require 'uri'

module Omni
  # omni-core's calls to omni-ai's runtime (Phase 7 S6), signed with a service
  # token (issuer omni-core, audience omni-ai, the conversation's workspace).
  class AiServiceClient
    class Error < StandardError; end

    AGENT_CACHE_TTL = 60
    # omni-ai down: remember "no agent" briefly so every message does not wait on it.
    AGENT_ERROR_TTL = 15
    LOOKUP_TIMEOUT = 2
    REPLY_TIMEOUT = 60
    VOICE_TIMEOUT = 10
    PRIVACY_TIMEOUT = 30

    def initialize(base_url: ENV.fetch('OMNI_AI_URL', 'http://omni-ai:8001'))
      @base_url = base_url.chomp('/')
    end

    # The inbox's channel agent ({agent_id, agent_name, routing_percentage, is_active}) or nil; cached 60 s.
    def inbox_agent(account_id:, inbox_id:)
      cached = ::Redis::Alfred.get(agent_cache_key(account_id, inbox_id))
      return decode_agent(cached) if cached

      agent, ttl = fetch_inbox_agent(account_id, inbox_id)
      ::Redis::Alfred.set(agent_cache_key(account_id, inbox_id), (agent || {}).to_json, ex: ttl)
      agent
    end

    # True only when the cache already says the inbox has no agent; never calls omni-ai.
    def known_without_agent?(account_id:, inbox_id:)
      cached = ::Redis::Alfred.get(agent_cache_key(account_id, inbox_id))
      cached.present? && decode_agent(cached).nil?
    end

    def reply(account_id:, conversation_id:, payload:)
      response = request(Net::HTTP::Post, "/v1/runtime/conversations/#{conversation_id}/reply",
                         account_id: account_id, body: payload, timeout: REPLY_TIMEOUT)
      raise Error, "omni-ai reply HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

      parse(response.body)
    end

    # Phase 7 voice add-on: queue a voice note's transcription; omni-ai answers 202 at once.
    def transcribe_voice_note(account_id:, conversation_id:, message_id:, attachment_id:)
      body = { conversation_id: conversation_id, message_id: message_id, attachment_id: attachment_id }
      response = request(Net::HTTP::Post, '/v1/runtime/voice-notes', account_id: account_id, timeout: VOICE_TIMEOUT, body: body)
      raise Error, "omni-ai voice note HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

      parse(response.body)
    end

    # Q3 customer sentiment: classify the last 6 customer messages; omni-ai writes back via internal API.
    def analyze_sentiment(account_id:, conversation_id:, last_customer_message_id:)
      body = { conversation_id: conversation_id, last_customer_message_id: last_customer_message_id }
      response = request(Net::HTTP::Post, '/v1/runtime/sentiment', account_id: account_id, timeout: VOICE_TIMEOUT, body: body)
      raise Error, "omni-ai sentiment HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

      parse(response.body)
    end

    # The workspace's own product search: {has_source, retailer_ids} (SKUs, best first).
    def product_search(account_id:, query:, agent_desktop_only:)
      response = request(Net::HTTP::Post, '/v1/runtime/product-search', account_id: account_id, timeout: VOICE_TIMEOUT,
                                                                        body: { query: query, agent_desktop_only: agent_desktop_only })
      raise Error, "omni-ai product search HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

      parse(response.body)
    end

    # A deleted contact: omni-ai forgets what it kept about its conversations (204, no body).
    def forget(account_id:, conversation_ids:, message_ids:)
      body = { conversation_ids: conversation_ids, message_ids: message_ids }
      response = request(Net::HTTP::Post, '/v1/runtime/forget', account_id: account_id, timeout: VOICE_TIMEOUT, body: body)
      raise Error, "omni-ai forget HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)
    end

    # Export and erase of one person (Omni::Privacy). A page of what is kept: { 'items' => [...], 'next' => ... or nil }.
    def export(account_id:, conversation_ids: [], user_id: nil, after: nil)
      page = privacy('export', account_id, { conversation_ids: conversation_ids, user_id: user_id, after: after })
      raise Error, 'omni-ai returned no export items' unless page['items'].is_a?(Array)

      page
    end

    # One part of the work; true when nothing is left. Costs and counts stay for the reports.
    def purge(account_id:, conversation_ids: [], message_ids: [], user_id: nil)
      privacy('purge', account_id, { conversation_ids: conversation_ids, message_ids: message_ids, user_id: user_id })['done'] == true
    end

    # Help centre articles changed: the knowledge source, when the workspace has one, is read again.
    def help_articles_changed(account_id:)
      response = request(Net::HTTP::Post, '/v1/runtime/help-articles', account_id: account_id, timeout: VOICE_TIMEOUT)
      raise Error, "omni-ai help articles HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)
    end

    # The installation owner's upper bound for this workspace's monthly AI cost (0: none).
    def set_cost_limit(account_id:, monthly_cost_cap_cents:)
      response = request(Net::HTTP::Put, '/v1/runtime/cost-limit', account_id: account_id, timeout: VOICE_TIMEOUT,
                                                                   body: { monthly_cost_cap_cents: monthly_cost_cap_cents })
      raise Error, "omni-ai cost limit HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)
    end

    private

    def privacy(what, account_id, body)
      response = request(Net::HTTP::Post, "/v1/runtime/privacy/#{what}", account_id: account_id, body: body.compact,
                                                                         timeout: PRIVACY_TIMEOUT)
      raise Error, "omni-ai privacy #{what} HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

      parse(response.body)
    end

    def agent_cache_key(account_id, inbox_id)
      "omni:ai:inbox_agent:#{account_id}:#{inbox_id}"
    end

    def fetch_inbox_agent(account_id, inbox_id)
      response = request(Net::HTTP::Get, "/v1/runtime/inboxes/#{inbox_id}/agent",
                         account_id: account_id, timeout: LOOKUP_TIMEOUT)
      return [nil, AGENT_CACHE_TTL] if response.is_a?(Net::HTTPNotFound)
      raise Error, "omni-ai inbox agent HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

      [parse(response.body), AGENT_CACHE_TTL]
    rescue Error => e
      Rails.logger.warn("[Omni::AiServiceClient] inbox agent lookup failed for inbox #{inbox_id}: #{e.message}")
      [nil, AGENT_ERROR_TTL]
    end

    def decode_agent(raw)
      agent = JSON.parse(raw)
      agent.presence
    rescue JSON::ParserError
      nil
    end

    def request(klass, path, account_id:, timeout:, body: nil)
      uri = URI.parse("#{@base_url}#{path}")
      req = klass.new(uri)
      req['Authorization'] = "Bearer #{Omni::ServiceToken.issue(audience: 'omni-ai', account_id: account_id)}"
      req['Accept'] = 'application/json'
      if body
        req['Content-Type'] = 'application/json'
        req.body = body.to_json
      end
      Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https', open_timeout: LOOKUP_TIMEOUT, read_timeout: timeout) do |http|
        http.request(req)
      end
    rescue Omni::ServiceToken::Error, SocketError, SystemCallError, Timeout::Error, IOError, OpenSSL::SSL::SSLError => e
      raise Error, "omni-ai unreachable: #{e.class}: #{e.message}"
    end

    def parse(body)
      parsed = JSON.parse(body.to_s)
      raise Error, 'omni-ai returned a non-object JSON body' unless parsed.is_a?(Hash)

      parsed
    rescue JSON::ParserError => e
      raise Error, "omni-ai returned invalid JSON: #{e.message}"
    end
  end
end
