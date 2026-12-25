# frozen_string_literal: true

require 'json'
require 'net/http'
require 'uri'

module Omni
  class MetaGraphClient
    # code and subcode are Meta's own, nil when Meta did not answer.
    class ApiError < StandardError
      attr_reader :code, :subcode

      def initialize(message = nil, code: nil, subcode: nil)
        super(message)
        @code = code
        @subcode = subcode
      end

      def code_label = [code, subcode].compact.join('/').presence
    end

    # OMNI_META_GRAPH_URL changes the host only; a version in it is ignored (MetaGraph has it).
    def initialize(host: ENV.fetch('OMNI_META_GRAPH_URL', 'https://graph.facebook.com'))
      @base_url = "#{host.chomp('/').sub(%r{/v\d+\.\d+\z}, '')}/#{MetaGraph.version}"
    end

    def reply_to_comment(comment_id:, message:, platform:, access_token:)
      edge = platform.to_s == 'instagram' ? 'replies' : 'comments'
      request_json(:post, "/#{comment_id}/#{edge}", body: { message: message }, access_token: access_token)
    end

    def reply_in_dm(account_external_id:, comment_id:, message:, access_token:, buttons: [])
      payload = {
        recipient: { comment_id: comment_id },
        message: private_reply_body(message, buttons)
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

    # The page's or account's latest posts, for choosing which posts a rule answers.
    def list_posts(account_external_id:, platform:, access_token:)
      instagram = platform.to_s == 'instagram'
      edge = instagram ? 'media?fields=id,permalink,caption' : 'feed?fields=id,permalink_url,message'
      data = request_json(:get, "/#{account_external_id}/#{edge}&limit=50", access_token: access_token)['data']
      Array(data).map do |post|
        { 'post_id' => post['id'].to_s, 'permalink' => post[instagram ? 'permalink' : 'permalink_url'],
          'text' => post[instagram ? 'caption' : 'message'].to_s.truncate(80) }
      end
    end

    private

    # Buttons only as link buttons; Meta's button template takes up to three.
    def private_reply_body(message, buttons)
      return { text: message } if buttons.blank?

      links = buttons.map { |b| { type: 'web_url', url: b['url'], title: b['title'] } }
      { attachment: { type: 'template', payload: { template_type: 'button', text: message, buttons: links } } }
    end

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
        error = parsed['error'].is_a?(Hash) ? parsed['error'] : {}
        raise ApiError.new(error['message'] || "Meta Graph API HTTP #{res.code}",
                           code: error['code']&.to_i, subcode: error['error_subcode']&.to_i)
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
      klass = { get: Net::HTTP::Get, delete: Net::HTTP::Delete }.fetch(method, Net::HTTP::Post)
      req = klass.new(uri.request_uri)
      req['Authorization'] = "Bearer #{access_token}"
      req['Content-Type'] = 'application/json'
      req.body = JSON.generate(body) if body
      req
    end
  end
end
