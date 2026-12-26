# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A channel webhook carries the customer's words and numbers: neither the job log
# nor the parameter log may keep them (wayfinder #28).
RSpec.describe Omni::WebhookBodyLimitMiddleware do
  let(:app) { ->(env) { [200, {}, [ActionDispatch::Request.new(env).filtered_parameters.to_json]] } }

  def logged(path, params = { entry: [{ text: 'call me on 01255500011' }] })
    env = Rack::MockRequest.env_for(path, method: 'POST', 'CONTENT_TYPE' => 'application/json', input: params.to_json)
    described_class.new(app).call(Rails.application.env_config.merge(env))[2].first
  end

  it 'filters every parameter of a channel webhook' do
    ['/webhooks/whatsapp/+15550100', '/webhooks/instagram', '/twilio/callback', '/api/omni/v1/webhooks/meta/comments'].each do |path|
      expect(logged(path)).not_to include('01255500011'), path
    end
  end

  # Review 2026-12-26, B43.
  it 'filters what people write and who they are in every other request' do
    personal = { content: 'card 4111', email: 'a@example.test', name: 'Mona', from: '01255500011', phone_number: '01255500011',
                 body: 'card 4111', title: 'card 4111', description: 'card 4111', description_html: '<p>card 4111</p>',
                 message: { text: 'card 4111' }, entry: ['card 4111'], messaging: ['card 4111'] }

    line = logged('/api/omni/v1/widget/abc/messages', personal.merge(conversation_id: 12, status: 'open', template_name: 'welcome'))

    expect(line).not_to match(/4111|Mona|example\.test|01255500011/)
    expect(JSON.parse(line)).to include('conversation_id' => 12, 'status' => 'open', 'template_name' => 'welcome')
  end

  it 'keeps the dates of a report readable' do
    dates = { 'from' => '2026-12-01', 'to' => '2026-12-31' }
    expect(JSON.parse(logged('/api/omni/v1/reports', dates))).to eq(dates)
    expect(logged('/api/omni/v1/reports', { from: '2026-12-01 card 4111' })).not_to include('4111')
    env = Rack::MockRequest.env_for('/api/omni/v1/reports?from=2026-12-01T00%3A00%3A00Z')
    request = ActionDispatch::Request.new(Rails.application.env_config.merge(env))
    expect(request.filtered_path).to eq('/api/omni/v1/reports?from=2026-12-01T00%3A00%3A00Z')
  end

  it 'filters a searched number in the address line' do
    env = Rack::MockRequest.env_for('/api/omni/v1/contacts?q=01255500011&page=2')
    request = ActionDispatch::Request.new(Rails.application.env_config.merge(env))
    expect(request.filtered_path).to eq('/api/omni/v1/contacts?q=[FILTERED]&page=2')
  end

  it 'logs an Instagram message and an Instagram comment without the words' do
    log = StringIO.new
    allow(Rails).to receive(:logger).and_return(ActiveSupport::Logger.new(log))
    message = { sender: { id: '1' }, recipient: { id: '2' }, message: { mid: 'mid-1', text: 'card 4111' } }
    comment = { sender: { id: '1' }, recipient: { id: '2' }, text: 'card 4111' }

    Webhooks::InstagramEventsJob.new.process_entries([{ messaging: [message] }, { changes: [{ value: comment }] }])

    expect(log.string).to include('mid-1')
    expect(log.string).not_to include('4111')
  end

  it 'keeps webhook job arguments out of the job log' do
    jobs = [Webhooks::WhatsappEventsJob, Webhooks::FacebookEventsJob, Webhooks::InstagramEventsJob, Omni::MetaCommentIngestJob,
            AgentBots::WebhookJob, Avatar::AvatarFromGravatarJob]
    jobs.each { |job| expect(job.log_arguments?).to be(false), job.name }
  end
end
