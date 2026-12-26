# frozen_string_literal: true

require 'tempfile'
require_relative '../../../../omni_spec_helper'

# Stands in for graph.facebook.com. `answer_send` replaces the answer to a send; returning nil accepts it.
class CampaignFakeGraph
  attr_reader :sends, :templates
  attr_accessor :token, :quality, :answer_send

  def initialize
    @sends = []
    @numbers = {}
    @token = 'tok-1'
    @quality = 'GREEN'
    @templates = [{ 'id' => '1001', 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING',
                    'status' => 'APPROVED', 'components' => [{ 'type' => 'BODY', 'text' => 'Hi {{1}}' }] }]
  end

  def register(waba_id, phone_number_id)
    @numbers[waba_id] = phone_number_id
  end

  def call(request)
    used = request.uri.query_values&.fetch('access_token', nil) || request.headers['Authorization'].to_s.delete_prefix('Bearer ')
    return reply(401, error: { code: 190, message: 'Error validating access token' }) unless used == token

    resource, edge = request.uri.path.split('/').drop(2)
    case edge
    when 'messages' then accept(resource, JSON.parse(request.body))
    when 'message_templates' then reply(200, data: templates)
    when 'phone_numbers' then reply(200, data: [{ id: @numbers[resource] }])
    else reply(200, node(resource))
    end
  end

  private

  def accept(phone_number_id, body)
    sends << body.merge('phone_number_id' => phone_number_id)
    answer_send&.call(body) || reply(200, messaging_product: 'whatsapp', messages: [{ id: "wamid.fake.#{sends.size}" }])
  end

  def node(id)
    return { id: id, name: 'Demo', owner_business_info: { id: "pf-#{id}", name: 'Demo' } } if @numbers.key?(id)

    { id: id, status: 'CONNECTED', quality_rating: quality, whatsapp_business_manager_messaging_limit: 'TIER_2K' }
  end

  def reply(status, body)
    { status: status, body: body.to_json, headers: { 'Content-Type' => 'application/json' } }
  end
end

# Phase 9 S6: acceptance against a fake Graph API (docs/phase-9-s6-acceptance.md). Everything runs through the
# real entry points (product API, signed webhooks, jobs); only HTTP to Meta is faked. No live result here.
# Webhook payload shapes: Meta's "WhatsApp webhooks reference" pages, listed in docs/phase-9-report.md.
RSpec.describe 'Campaign acceptance against a fake Graph API', type: :request do
  include ActiveJob::TestHelper

  let(:graph) { CampaignFakeGraph.new }
  let(:world) { workspace('a', phone: '+201200000901') }
  let(:people) { (1..4).map { |i| "+20120000000#{i}" } }

  before do
    Redis::Alfred.with { |conn| conn.keys('omni:tb:*').each { |key| conn.del(key) } }
    stub_request(:any, %r{\Ahttps://graph\.facebook\.com/}).to_return { |request| graph.call(request) }
  end

  # A workspace, its admin, and a number connected through the product's own channel form fields.
  def workspace(tag, phone:)
    account = Account.create!(name: "Acceptance #{tag}")
    user = User.create!(email: "s6.#{tag}@demo.local", name: "S6 #{tag}", password: 'Password123!')
    Omni::OidcIdentity.create!(issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: "sub-s6-#{tag}", user: user,
                               omni_role: 'admin', last_synced_at: Time.current)
    AccountUser.create!(account: account, user: user, role: :administrator)
    Omni::WorkspaceMembership.create!(account: account, user: user, role: 'admin')
    ids = { phone: phone, pn: "pn-s6#{tag}-#{SecureRandom.hex(4)}", waba: "waba-s6#{tag}-#{SecureRandom.hex(4)}", secret: "secret-#{tag}" }
    graph.register(ids[:waba], ids[:pn])
    team = ids.merge(account: account, user: user, tag: tag)
    perform_enqueued_jobs(only: Omni::WhatsappTemplateSyncJob) do
      api(team, :post, '/channels', channel_kind: 'whatsapp_cloud', name: "WA #{tag}", tag: "s6_#{tag}", phone_number: phone,
                                    phone_number_id: ids[:pn], business_account_id: ids[:waba], api_key: graph.token,
                                    app_secret: ids[:secret])
    end
    expect(response).to have_http_status(:created), response.body
    team.merge(channel_id: response.parsed_body.dig('channel', 'id'))
  end

  def headers(team)
    token = OmniJwtTestHelper.build_token('sub' => "sub-s6-#{team[:tag]}", 'email' => team[:user].email, 'omni_roles' => ['omni_admin'])
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => team[:account].id.to_s }
  end

  def api(team, verb, path, body = nil)
    options = { headers: headers(team) }
    options.merge!(params: body, as: :json) if body && verb != :get
    send(verb, "/api/omni/v1#{path}", **options)
    response.parsed_body
  end

  def upload(team, numbers)
    file = Tempfile.new(['audience', '.csv'])
    file.write("phone,name\n#{numbers.map { |number| "#{number},Demo" }.join("\n")}\n")
    file.close
    post '/api/omni/v1/campaigns/audience-uploads', headers: headers(team), params: {
      file: Rack::Test::UploadedFile.new(file.path, 'text/csv', original_filename: 'list.csv'),
      channel_id: team[:channel_id], consent: { source: 'web_form' }.to_json
    }
    expect(response).to have_http_status(:created), response.body
    response.parsed_body
  end

  def launch(team, numbers, audience: upload(team, numbers))
    api(team, :post, '/campaigns', idempotency_key: SecureRandom.uuid, name: 'Acceptance', channel_id: team[:channel_id],
                                   template_name: 'promo', language: 'en_US', audience_upload_id: audience['id'])
    expect(response).to have_http_status(:created), response.body
    Omni::Campaign.find(response.parsed_body['id'])
  end

  def dispatch(campaign)
    Omni::CampaignDispatchJob.perform_now(campaign.id)
  end

  # For tests that move time: the pace buckets then follow the same clock as the database.
  def dispatch_in_test_time(campaign)
    Omni::CampaignDispatcher.new(campaign.id, clock: -> { Time.current.to_f }).call
  end

  def rows(campaign)
    Omni::CampaignRecipient.where(campaign_id: campaign.id).order(:id).to_a
  end

  def webhook(team, field, value)
    body = { object: 'whatsapp_business_account',
             entry: [{ id: team[:waba], time: Time.current.to_i, changes: [{ field: field, value: value }] }] }.to_json
    signature = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', team[:secret], body)}"
    perform_enqueued_jobs(only: [Webhooks::WhatsappEventsJob, Omni::WhatsappTemplateSyncJob]) do
      post '/webhooks/whatsapp', params: body, headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => signature }
    end
    expect(response).to have_http_status(:ok)
  end

  def messages_value(team, extra)
    { messaging_product: 'whatsapp',
      metadata: { display_phone_number: team[:phone].delete_prefix('+'), phone_number_id: team[:pn] } }.merge(extra)
  end

  def report(team, row, status, wamid: row.wamid, **extra)
    webhook(team, 'messages', messages_value(team, statuses: [{
      id: wamid, status: status, timestamp: Time.current.to_i.to_s, recipient_id: row.phone_e164.delete_prefix('+'),
      biz_opaque_callback_data: "omni-cr:#{row.id}"
    }.merge(extra)]))
  end

  def inbound(team, from, text, context: nil)
    wa_id = from.delete_prefix('+')
    id = "wamid.in.#{SecureRandom.hex(6)}"
    message = { from: wa_id, id: id, timestamp: Time.current.to_i.to_s, type: 'text', text: { body: text } }
    message[:context] = { from: team[:phone].delete_prefix('+'), id: context } if context
    webhook(team, 'messages', messages_value(team, contacts: [{ profile: { name: 'Demo' }, wa_id: wa_id }], messages: [message]))
    Message.find_by!(source_id: id)
  end

  def template_event(team, field, extra)
    webhook(team, field, { message_template_id: 1001, message_template_name: 'promo', message_template_language: 'en-US' }.merge(extra))
  end

  it 'S6-1: sends, takes reports out of order, opens an attributed reply, honours a stop and reports the numbers' do
    campaign = launch(world, people)
    dispatch(campaign)
    anna, basel, carim, dina = rows(campaign)

    expect(graph.sends.map { |sent| sent['to'] }).to eq(people.map { |number| number.delete_prefix('+') })
    expect(graph.sends.first).to include('phone_number_id' => world[:pn], 'biz_opaque_callback_data' => "omni-cr:#{anna.id}")
    expect(graph.sends.first['template']).to include('name' => 'promo', 'language' => include('code' => 'en_US'))

    %w[read delivered sent read].each { |status| report(world, anna, status) }
    2.times { report(world, basel, 'delivered') }
    2.times { report(world, carim, 'failed', errors: [{ code: 131_026, title: 'Message undeliverable' }]) }
    report(world, carim, 'sent')
    report(world, dina, 'sent')

    expect(rows(campaign).map(&:status)).to eq(%w[read delivered failed sent])

    reply = inbound(world, people[0], 'Tell me more', context: anna.wamid)
    expect(anna.reload.conversation_id).to eq(reply.conversation_id)
    expect(reply.conversation.reload.custom_attributes['campaign_id']).to eq(campaign.id)
    inbound(world, people[1], 'STOP')

    detail = api(world, :get, "/campaigns/#{campaign.id}")
    expect(detail['status']).to eq('completed')
    expect(detail['counters']).to include('total' => 4, 'sent' => 3, 'delivered' => 2, 'read' => 1, 'failed' => 1, 'replied' => 2)
    expect(detail['failure_reasons']).to eq([{ 'error_code' => '131026', 'error_title' => 'Message undeliverable', 'count' => 1 }])
    listed = api(world, :get, "/campaigns/#{campaign.id}/recipients")['data']
    expect(listed.first['conversation_id']).to eq(reply.conversation_id)
    expect(response.body).not_to include(people[0].delete_prefix('+'))

    audience = upload(world, people)
    expect(audience['skipped']).to include('opted_out' => 1)
    dispatch(launch(world, people, audience: audience))
    expect(graph.sends.drop(4).map { |sent| sent['to'] }).to eq(people.values_at(0, 2, 3).map { |number| number.delete_prefix('+') })
  end

  it 'S6-2: waits out a Meta rate limit, and gives a number up after five attempts' do
    limited = { status: 429, body: { error: { code: 130_429, message: 'Rate limit hit' } }.to_json,
                headers: { 'Content-Type' => 'application/json' } }
    campaign = launch(world, people.first(1))
    graph.answer_send = ->(_body) { limited if graph.sends.size == 1 }

    dispatch_in_test_time(campaign)
    dispatch_in_test_time(campaign)
    expect([graph.sends.size, rows(campaign).first.status]).to eq([1, 'pending'])

    travel 3.seconds
    dispatch_in_test_time(campaign)
    expect([graph.sends.size, rows(campaign).first.status]).to eq([2, 'sent'])

    refused = launch(world, people.last(1))
    graph.answer_send = ->(_body) { limited }
    7.times do
      travel 61.seconds
      dispatch_in_test_time(refused)
    end
    expect(graph.sends.size).to eq(7)
    expect(rows(refused).first).to have_attributes(status: 'failed', error_code: '130429', attempts: 5)
    expect(refused.reload.status).to eq('completed')
  end

  it 'S6-3: stops a running campaign when Meta pauses its template, and resumes it once approved again' do
    stub_const('Omni::CampaignDispatcher::MAX_JOB_SECONDS', 0) # one message per job, so the event lands mid-run
    campaign = launch(world, people.first(2))
    dispatch(campaign)

    graph.templates.first['status'] = 'PAUSED'
    template_event(world, 'message_template_status_update', event: 'PAUSED', reason: 'NONE')
    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'template_not_approved')
    dispatch(campaign)
    api(world, :post, "/campaigns/#{campaign.id}/resume", {})
    expect([response.status, response.parsed_body['code'], graph.sends.size]).to eq([409, 'template_not_approved', 1])

    graph.templates.first['status'] = 'APPROVED'
    template_event(world, 'message_template_status_update', event: 'APPROVED', reason: 'NONE')
    api(world, :post, "/campaigns/#{campaign.id}/resume", {})
    expect(response).to have_http_status(:ok)
    dispatch(campaign)
    expect(graph.sends.map { |sent| sent['to'] }.uniq.size).to eq(2)
    expect(rows(campaign).map(&:status)).to eq(%w[sent sent])
  end

  it 'S6-3: pauses on the locale form of the quality and category events' do
    red = launch(world, people.first(1))
    template_event(world, 'message_template_quality_update', previous_quality_score: 'GREEN', new_quality_score: 'RED')
    expect(red.reload).to have_attributes(status: 'paused', pause_reason: 'quality')

    moved = launch(world, people.last(1))
    template_event(world, 'template_category_update', previous_category: 'MARKETING', new_category: 'UTILITY')
    expect(moved.reload).to have_attributes(status: 'paused', pause_reason: 'template_not_approved')
  end

  it 'S6-8: keeps sending when Meta only stops the account from adding numbers' do
    campaign = launch(world, people.first(1))
    restriction = lambda do |*types|
      webhook(world, 'account_update', event: 'ACCOUNT_RESTRICTION',
                                       restriction_info: types.map { |type| { restriction_type: type, expiration: 2.days.from_now.to_i } })
    end

    restriction.call('RESTRICTED_ADD_PHONE_NUMBER_ACTION')
    expect(campaign.reload.status).to eq('running')

    restriction.call('RESTRICTED_BIZ_INITIATED_MESSAGING', 'RESTRICTED_ADD_PHONE_NUMBER_ACTION')
    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'account_restricted')
  end

  it 'S6-4: pauses on an expired token and goes on after it is replaced, without losing or repeating anyone' do
    stub_const('Omni::CampaignDispatcher::MAX_JOB_SECONDS', 0)
    campaign = launch(world, people.first(2))
    dispatch(campaign)

    graph.token = 'tok-2'
    dispatch(campaign)
    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'token_invalid')
    expect(rows(campaign).map(&:status)).to eq(%w[sent pending])

    api(world, :patch, "/channels/#{world[:channel_id]}", api_key: 'tok-2')
    expect(response).to have_http_status(:ok), response.body
    api(world, :post, "/campaigns/#{campaign.id}/resume", {})
    dispatch(campaign)
    expect(rows(campaign).map(&:status)).to eq(%w[sent sent])
    expect(graph.sends.size).to eq(2) # the refused request never reached the send handler
  end

  it 'S6-5: never repeats a message Meta accepted before the connection timed out, and settles it from the report' do
    graph.answer_send = ->(_body) { raise Net::ReadTimeout }
    campaign = launch(world, people.first(1))
    dispatch(campaign)
    row = rows(campaign).first
    expect(row).to have_attributes(status: 'unknown', wamid: nil)

    travel 10.minutes
    Omni::CampaignWatchdogJob.perform_now
    dispatch(campaign)
    expect(graph.sends.size).to eq(1)

    report(world, row, 'delivered', wamid: 'wamid.late.1')
    expect(row.reload).to have_attributes(status: 'delivered', wamid: 'wamid.late.1', error_code: nil, error_title: nil)
    expect(api(world, :get, "/campaigns/#{campaign.id}")['counters']).to include('sent' => 1, 'delivered' => 1)
  end

  it 'S6-6: keeps two workspaces apart when they message the same customer' do
    other = workspace('b', phone: '+201200000902')
    mine = launch(world, people.first(1))
    theirs = launch(other, people.first(1))
    dispatch(mine)
    dispatch(theirs)
    my_row = rows(mine).first

    report(other, my_row, 'read') # names my row through their number
    expect(my_row.reload.status).to eq('sent')

    reply = inbound(other, people[0], 'STOP')
    expect(reply.account_id).to eq(other[:account].id)
    expect([rows(theirs).first.replied_at.present?, my_row.reload.replied_at]).to eq([true, nil])

    api(other, :get, "/campaigns/#{mine.id}")
    expect(response).to have_http_status(:not_found)
    expect(upload(other, people.first(1))['skipped']).to include('opted_out' => 1)
    expect(upload(world, people.first(1))['valid_count']).to eq(1)
  end

  it 'S6-7: reads a RED rating from the number, stops, and allows resume after it recovers' do
    campaign = launch(world, people.first(1))
    graph.quality = 'RED'
    travel 11.minutes
    Omni::CampaignWatchdogJob.perform_now
    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'quality')
    api(world, :post, "/campaigns/#{campaign.id}/resume", {})
    expect(response).to have_http_status(:conflict)

    graph.quality = 'GREEN'
    travel 11.minutes
    Omni::CampaignWatchdogJob.perform_now
    api(world, :post, "/campaigns/#{campaign.id}/resume", {})
    expect(response).to have_http_status(:ok)
    dispatch(campaign)
    expect(rows(campaign).first.status).to eq('sent')
  end
end
