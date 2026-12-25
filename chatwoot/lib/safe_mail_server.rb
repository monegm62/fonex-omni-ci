require 'ssrf_filter'

module SafeMailServer
  MAX_ADDRESSES = 3

  class DisallowedAddressError < SocketError; end

  module_function

  # The addresses to connect to: public ones only, unless the installation lists the host (finding 11).
  def resolve(host)
    return [host] if allowed_internal?(host)

    addresses = SsrfFilter::DEFAULT_RESOLVER.call(host.to_s)
    safe = addresses.present? && addresses.all? { |ip| public_address?(ip) || allowed_internal?(ip) }
    raise DisallowedAddressError, "#{host} is not a public address" unless safe

    addresses.partition(&:ipv4?).flatten.first(MAX_ADDRESSES).map(&:to_s)
  end

  # OMNI_MAIL_ALLOWED_INTERNAL_HOSTS: exact host names or addresses of mail servers inside the network.
  def allowed_internal?(host)
    listed = ENV.fetch('OMNI_MAIL_ALLOWED_INTERNAL_HOSTS', '').split(',').map { |entry| normalise(entry) }
    listed.include?(normalise(host))
  end

  def normalise(host)
    host.to_s.strip.downcase.chomp('.')
  end

  def public_address?(ip)
    return false if ip.ipv6? && SsrfFilter::NAT64_LOCAL_PREFIX.dup.include?(ip)

    blocked_ranges = ip.ipv4? ? SsrfFilter::IPV4_BLACKLIST : SsrfFilter::IPV6_BLACKLIST
    blocked_ranges.none? { |range| range.include?(ip) }
  end
end
