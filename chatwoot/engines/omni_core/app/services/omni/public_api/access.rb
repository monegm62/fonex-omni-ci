# frozen_string_literal: true

module Omni
  module PublicApi
    # Who is calling, decided before the router answers. While it is not `open?` the route does not
    # exist for the caller: the answer is the one of any address the product does not know.
    #
    # Nothing here is cached: a key that is revoked, or a switch turned Off, counts from the next request.
    class Access
      ENV_KEY = 'omni.public_api.access'
      MAX_BODY_BYTES = 64.kilobytes

      # api_key and setting are nil until the caller is known; refusal says why it is not let in.
      attr_reader :api_key, :setting, :refusal, :rate, :raw_body

      def self.of(request)
        request.env[ENV_KEY] ||= new(request)
      end

      # For `constraints` in the routes.
      def self.matches?(request)
        of(request).open?
      end

      def initialize(request)
        @request = request
        @open = PublicApi.enabled_anywhere?
        decide if @open
      end

      def open?
        @open
      end

      def body_too_large?
        raw_body.bytesize > MAX_BODY_BYTES
      end

      private

      def decide
        address = @request.remote_ip
        @rate = RateLimit.count('address', counted_as(address))
        return refuse(:rate_limited) if rate.exceeded?

        key = Omni::ApiKey.authenticate(bearer_token)
        return refuse_key(address) unless key&.allows_address?(address)

        @setting = PublicApi.open_settings.find_by(account_id: key.account_id)
        return @open = false unless setting

        @api_key = key
        @rate = RateLimit.count('key', key.id)
        return refuse(:rate_limited) if rate.exceeded?

        key.stamp_use!(address)
        take_body
      end

      # A wrong, revoked or expired key, and a right one from another address, are told apart nowhere.
      def refuse_key(address)
        failed = RateLimit.count('failed', counted_as(address))
        return refuse(:unauthorized) unless failed.exceeded?

        @rate = failed
        refuse(:rate_limited)
      end

      # One caller with IPv6 owns a whole /64, and could use a new address for every call.
      def counted_as(address)
        ip = IPAddr.new(address.to_s).native
        (ip.ipv6? ? ip.mask(64) : ip).to_s
      rescue IPAddr::Error
        address.to_s
      end

      def refuse(reason)
        @refusal = reason
        take_body
      end

      # Read here, with a limit, and kept from Rails: it would parse any size and any format, and write
      # the fields (names, numbers, message text) to the request log.
      def take_body
        @raw_body = refusal ? '' : @request.body&.read(MAX_BODY_BYTES + 1).to_s
        @request.set_header('action_dispatch.request.request_parameters', {})
        @request.set_header('action_dispatch.parameter_filter', [/./])
      end

      def bearer_token
        scheme, token = @request.headers['Authorization'].to_s.split(' ', 2)
        scheme.to_s.casecmp?('Bearer') ? token : nil
      end
    end
  end
end
