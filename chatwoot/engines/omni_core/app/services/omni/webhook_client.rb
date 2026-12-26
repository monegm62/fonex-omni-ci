# frozen_string_literal: true

require 'openssl'
require 'socket'
require 'timeout'

module Omni
  # One POST to a webhook's address, and the number the receiver answers with.
  #
  # - https to a host name with a public address only, never to an address written as a number. The name is
  #   resolved here and the connection goes to exactly the address that was checked, so a DNS answer that
  #   changes in between leads nowhere.
  # - A redirect is an answer like any other: it is never followed.
  # - Written on the socket because Net::HTTP reads an answer's headers without a limit: a receiver could
  #   fill the worker's memory. Only the first line is wanted here, and no more than MAX_ANSWER is read.
  class WebhookClient
    # `code` is what the delivery log shows. The receiver's own words are never kept.
    class RefusedError < StandardError
      attr_reader :code

      def initialize(code)
        @code = code
        super
      end
    end

    PORTS = [443, 8443].freeze
    # The last part of a name starts with a letter, which no way of writing an IP address does.
    HOST_NAME = /\.[a-z][a-z0-9-]*\.?\z/i
    CONNECT_TIMEOUT = 3
    # For all of it: the name, the connection, the request and the answer.
    DEADLINE = 5
    MAX_ANSWER = 4096
    STATUS_LINE = %r{\AHTTP/1\.[01] (\d{3})[ \r]}

    # => [URI, the public address to connect to]
    def self.resolve!(url)
      uri = URI.parse(url.to_s)
      raise RefusedError, 'invalid_address' unless acceptable?(uri)

      addresses = Timeout.timeout(CONNECT_TIMEOUT) { SsrfFilter::DEFAULT_RESOLVER.call(uri.hostname) }
      raise RefusedError, 'unknown_host' if addresses.empty?
      raise RefusedError, 'address_not_public' unless addresses.all? { |ip| SafeMailServer.public_address?(ip) }

      [uri, (addresses.select(&:ipv4?).presence || addresses).sample.to_s]
    rescue URI::InvalidURIError
      raise RefusedError, 'invalid_address'
    rescue Timeout::Error, Resolv::ResolvError
      raise RefusedError, 'unknown_host'
    end

    def self.acceptable?(uri)
      uri.is_a?(URI::HTTPS) && uri.hostname.to_s.match?(HOST_NAME) && uri.userinfo.nil? && uri.fragment.nil? &&
        PORTS.include?(uri.port) && !own_host?(uri)
    end
    private_class_method :acceptable?

    # The product calling itself could go round for ever.
    def self.own_host?(uri)
      own = URI.parse(ENV.fetch('FRONTEND_URL', '')).hostname
      own.present? && own.chomp('.').casecmp?(uri.hostname.chomp('.'))
    rescue URI::InvalidURIError
      false
    end
    private_class_method :own_host?

    # cert_store: another set of trusted authorities, for tests.
    def initialize(cert_store: nil)
      @cert_store = cert_store
    end

    def post(url, headers:, body:)
      Timeout.timeout(DEADLINE) do
        uri, address = self.class.resolve!(url)
        connect(uri, address) do |socket|
          socket.write(request_text(uri, headers, body))
          status_of(first_line(socket))
        end
      end
    rescue Timeout::Error
      raise RefusedError, 'timeout'
    rescue OpenSSL::SSL::SSLError
      raise RefusedError, 'tls_failed'
    rescue SystemCallError, SocketError, IOError
      raise RefusedError, 'unreachable'
    end

    private

    def connect(uri, address)
      tcp = Socket.tcp(address, uri.port, connect_timeout: CONNECT_TIMEOUT)
      context = OpenSSL::SSL::SSLContext.new
      # Verifies the certificate and the name on it.
      context.set_params(cert_store: @cert_store || OpenSSL::SSL::SSLContext::DEFAULT_CERT_STORE, min_version: OpenSSL::SSL::TLS1_2_VERSION)
      socket = OpenSSL::SSL::SSLSocket.new(tcp, context)
      socket.hostname = uri.hostname
      socket.connect
      yield socket
    ensure
      socket&.close
      tcp&.close
    end

    def request_text(uri, headers, body)
      host = uri.port == uri.default_port ? uri.host : "#{uri.host}:#{uri.port}"
      lines = { 'Host' => host, 'User-Agent' => 'Omni-Webhooks/1.0', 'Content-Type' => 'application/json',
                'Content-Length' => body.bytesize, 'Connection' => 'close' }.merge(headers)
      "POST #{uri.request_uri} HTTP/1.1\r\n#{lines.map { |name, value| "#{name}: #{value}\r\n" }.join}\r\n".b + body.b
    end

    def first_line(socket)
      answer = +''.b
      answer << socket.readpartial(MAX_ANSWER - answer.bytesize) until answer.include?("\r\n") || answer.bytesize >= MAX_ANSWER
      answer
    end

    def status_of(answer)
      answer[STATUS_LINE, 1]&.to_i || raise(RefusedError, 'bad_answer')
    end
  end
end
