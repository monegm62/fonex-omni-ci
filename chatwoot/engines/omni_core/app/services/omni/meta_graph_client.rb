# frozen_string_literal: true

require 'json'
require 'net/http'
require 'uri'

module Omni
  class MetaGraphClient
    class ApiError < StandardError; end

    # OMNI_META_GRAPH_URL changes the host only; a version in it is ignored (MetaGraph has it).
    def initialize(host: ENV.fetch('OMNI_META_GRAPH_URL', 'https://graph.facebook.com'))
      @base_url = "#{host.chomp('/').sub(%r{/v\d+\.\d+\z}, '')}/#{MetaGraph.version}"
    end

    def reply_to_comment(comment_id:, message:, platform:, access_token:)
      edge = platform.to_s == 'instagram' ? 'replies' : 'comments'
      request_json(:post, "/#{comment_id}/#{edge}", body: { message: message }, access_token: access_token)
    end

    def reply_in_dm(account_external_id:, comment_id:, message:, access_token:)
      payload = {
        recipient: { comment_id: comment_id },
        message: { text: message }
      }
      request_json(:post, "/#{account_external_id}/messages", body: payload, access_token: access_token)
    end

    def set_comment_hidden(comment_id:, hidden:, platform:, access_token:)
      body = platform.to_s == 'instagram' ? { hide: hidden } : { is_hidden: hidden }
      request_json(:post, "/#{comment_id}", body: body, access_token: access_token)
    end

    def delete_comment(comment_id:, access_token:)
      request_json(:delete, "/#{comment_id}", access_token: access_token)
    end

    private

    def request_json(method, path, access_token:, body: nil)
      uri = URI.parse("#{@base_url}#{path}")
      http = Net::HTTP.new(uri.host, uri.port)
      http.use_ssl = uri.scheme == 'https'
      http.open_timeout = 5
      http.read_timeout = 10

      req = build_http_request(method, uri, access_token, body)
      res = http.request(req)
      parsed = res.body.present? ? JSON.parse(res.body) : {}
      unless res.is_a?(Net::HTTPSuccess)
        msg = parsed.dig('error', 'message') || "Meta Graph API HTTP #{res.code}"
        raise ApiError, msg
      end
      parsed
    rescue JSON::ParserError => e
      raise ApiError, "Invalid Meta API JSON response: #{e.message}"
    rescue ApiError
      raise
    rescue StandardError => e
      raise ApiError, "Meta Graph API request failed: #{e.message}"
    end

    def build_http_request(method, uri, access_token, body)
      klass = method == :delete ? Net::HTTP::Delete : Net::HTTP::Post
      req = klass.new(uri.request_uri)
      req['Authorization'] = "Bearer #{access_token}"
      req['Content-Type'] = 'application/json'
      req.body = JSON.generate(body) if body
      req
    end
  end
end
