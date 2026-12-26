# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Review of phases 4-6 (Must fix 1-3): the Realtime Monitor keeps a restricted
# supervisor inside their workgroups on the REST rows and on the websocket.
RSpec.describe 'Omni Realtime Monitor — review fixes for restricted supervisors', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Monitor Review') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:, name: nil)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => name || "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers, token]
  end

  def create_workgroup(name, member_ids, actor)
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: name, priority: 1, member_ids: member_ids }, actor: actor
    )
  end

  def fake_connection
    double('ActionCableConnection', identifiers: [], logger: Rails.logger, server: ActionCable.server,
                                    transmissions: [], transmit: nil)
  end

  # Subscribes a monitor channel and records its streams and transmissions.
  def subscribe_monitor(token)
    channel = Omni::MonitorChannel.new(fake_connection, 'mon', { token: token, account_id: workspace.id })
    log = { streams: [], stopped: 0, transmitted: [] }
    allow(channel).to receive(:stream_from) { |stream| log[:streams] << stream }
    allow(channel).to receive(:stop_all_streams) { log[:stopped] += 1 }
    allow(channel).to receive(:transmit) { |data| log[:transmitted] << data }
    channel.subscribed
    [channel, log]
  end

  it 'keeps the picture coming while a page is open, and only then' do
    _, _, token = provision_user(role: 'supervisor', email: 'rv.watch@demo.local', sub: 'sub-rv-watch')
    watch = Omni::MonitorSnapshotPublisher.watch_key(workspace.id)
    Redis::Alfred.delete(watch)
    expect(Omni::MonitorSnapshotPublisher.watched?(workspace.id)).to be(false)
    channel, = subscribe_monitor(token)
    expect(Omni::MonitorSnapshotPublisher.watched?(workspace.id)).to be(true)

    Redis::Alfred.delete(watch)
    channel.send(:revalidate)
    expect(Omni::MonitorSnapshotPublisher.watched?(workspace.id)).to be(true)
  end

  it 'tells the client to subscribe again when its token expired instead of going silent (Must fix 1)' do
    sup, _, sup_tok = provision_user(role: 'supervisor', email: 'rv.exp@demo.local', sub: 'sub-rv-exp')
    channel, log = subscribe_monitor(sup_tok)
    user_stream = Omni::AccessInvalidation.monitor_user_stream(workspace.id, sup.id)
    expect(log[:streams]).to eq([Omni::MonitorBroadcaster.full_stream(workspace.id), user_stream])

    channel.send(:revalidate)
    expect(log[:transmitted]).to be_empty

    travel_to(1.hour.from_now) do
      channel.send(:revalidate)
      channel.send(:revalidate)
    end
    expect(log[:stopped]).to eq(1)
    expect(log[:transmitted]).to eq([{ event: 'monitor.reauth_required', data: {} }])
  end

  it 'moves a supervisor to the signals stream when "filter by assigned workgroup" turns on (Must fix 2)' do
    sup, _, sup_tok = provision_user(role: 'supervisor', email: 'rv.flip@demo.local', sub: 'sub-rv-flip')
    setting = Omni::WorkspaceSetting.find_or_create_by!(account: workspace)
    channel, log = subscribe_monitor(sup_tok)
    full = Omni::MonitorBroadcaster.full_stream(workspace.id)
    signals = Omni::MonitorBroadcaster.signals_stream(workspace.id)
    user_stream = Omni::AccessInvalidation.monitor_user_stream(workspace.id, sup.id)
    expect(log[:streams]).to eq([full, user_stream])

    setting.update!(filter_by_assigned_workgroup: true)
    channel.send(:revalidate)
    expect(log[:stopped]).to eq(1)
    expect(log[:streams]).to eq([full, user_stream, signals, user_stream])
    expect(log[:transmitted]).to eq([{ event: 'monitor.scope_changed', data: { restricted: true } }])

    channel.send(:revalidate)
    expect(log[:streams]).to eq([full, user_stream, signals, user_stream])

    setting.update!(filter_by_assigned_workgroup: false)
    channel.send(:revalidate)
    expect(log[:streams]).to eq([full, user_stream, signals, user_stream, full, user_stream])
    expect(channel.send(:subscription_rejected?)).to be_falsey
  end

  it 'lists only the visible workgroups of a peer to a restricted supervisor (Must fix 3)' do
    admin, = provision_user(role: 'admin', email: 'rv.adm@demo.local', sub: 'sub-rv-adm')
    sup, sup_h, = provision_user(role: 'supervisor', email: 'rv.sup@demo.local', sub: 'sub-rv-sup')
    sara, = provision_user(role: 'agent', email: 'rv.sara@demo.local', sub: 'sub-rv-sara', name: 'Sara Peer')
    visible = create_workgroup('Visible Desk', [sup.id, sara.id], admin)
    hidden = create_workgroup('Hidden Billing', [sara.id], admin)
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)

    get '/api/omni/v1/monitor/members', headers: sup_h
    expect(response).to have_http_status(:ok)
    row = response.parsed_body['members'].find { |m| m['user_id'] == sara.id }
    expect(row['assigned_groups'].map { |g| g['id'] }).to eq([visible.id])
    expect(row['assigned_groups_count']).to eq(1)
    expect(response.body).not_to include('Hidden Billing')

    get '/api/omni/v1/monitor/members', params: { workgroup_id: hidden.id }, headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['members'].map { |m| m['user_id'] }).not_to include(sara.id)
  end
end
