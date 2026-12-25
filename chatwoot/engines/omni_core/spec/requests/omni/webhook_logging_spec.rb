# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A channel webhook carries the customer's words and numbers: neither the job log
# nor the parameter log may keep them (wayfinder #28).
RSpec.describe Omni::WebhookBodyLimitMiddleware do
  let(:app) { ->(env) { [200, {}, [ActionDispatch::Request.new(env).filtered_parameters.to_json]] } }

  def logged(path)
    env = Rack::MockRequest.env_for(path, method: 'POST', 'CONTENT_TYPE' => 'application/json',
                                          input: { entry: [{ text: 'call me on 01255500011' }] }.to_json)
    described_class.new(app).call(Rails.application.env_config.merge(env))[2].first
  end

  it 'filters every parameter of a channel webhook' do
    ['/webhooks/whatsapp/+15550100', '/webhooks/instagram', '/twilio/callback', '/api/omni/v1/webhooks/meta/comments'].each do |path|
      expect(logged(path)).not_to include('01255500011'), path
    end
  end

  it 'leaves other requests as they were' do
    expect(logged('/api/omni/v1/me')).to include('01255500011')
  end

  it 'keeps webhook job arguments out of the job log' do
    jobs = [Webhooks::WhatsappEventsJob, Webhooks::FacebookEventsJob, Webhooks::InstagramEventsJob, Omni::MetaCommentIngestJob]
    jobs.each { |job| expect(job.log_arguments?).to be(false), job.name }
  end
end
