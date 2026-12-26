# frozen_string_literal: true

require_relative '../omni_spec_helper'

# mi-15, wa-15: Meta sends the events of every company from a few addresses.
RSpec.describe 'Request limits for Meta\'s signed webhooks', type: :request do
  around do |example|
    enabled = Rack::Attack.enabled
    store = Rack::Attack.cache.store
    Rack::Attack.enabled = true
    Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
    freeze_time { example.run }
  ensure
    Rack::Attack.enabled = enabled
    Rack::Attack.cache.store = store
  end

  def throttled?(path, times)
    throttle = Rack::Attack.throttles.values.select { |rule| rule.name.in?(%w[req/ip omni/webhooks/ip omni/webhooks/meta/ip]) }
    request = Rack::Attack::Request.new(Rack::MockRequest.env_for(path, method: 'POST', 'REMOTE_ADDR' => '203.0.113.9'))
    Array.new(times) { throttle.map { |rule| rule.matched_by?(request) }.any? }.last
  end

  %w[/bot /webhooks/instagram /webhooks/whatsapp /webhooks/whatsapp/+201200000001 /api/omni/v1/webhooks/meta/comments].each do |path|
    it "takes 3100 calls a minute at #{path}, but not without end" do
      expect(throttled?(path, 3_100)).to be(false)
      expect(throttled?(path, 27_000)).to be(true)
    end
  end

  it 'keeps the general limit for every other path' do
    expect(throttled?('/api/omni/v1/me', 3_100)).to be(true)
    expect(throttled?('/bots', 3_100)).to be(true)
  end
end
