# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 review fix F10:
# - Default workspace timezone is Africa/Cairo (from OMNI_DEFAULT_TIMEZONE).
# - Existing workspaces with UTC saved keep UTC.
# - Business Info lets Admin edit timezone (any valid IANA zone).
# - New shifts without explicit timezone inherit workspace timezone.
# - Egypt DST works on both sides of the spring-forward transition (UTC+2 vs UTC+3).
RSpec.describe 'Omni API v1 — F10 Timezone Defaults & Egypt DST', type: :request do
  let!(:workspace) { Account.create!(name: 'TZ Demo WS') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision!(role, sub:, email:, name:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => name, 'omni_roles' => ["omni_#{role}"])
    hdrs = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: hdrs
    expect(response).to have_http_status(:ok)
    [User.find_by!(email: email), hdrs]
  end

  let!(:admin_pair) { provision!('admin', sub: 'sub-tz-adm', email: 'tz.adm@demo.local', name: 'TZ Admin') }
  let(:admin_h) { admin_pair[1] }

  it 'defaults to Africa/Cairo when no settings row exists, preserves saved UTC, and allows Admin edit on Business Info' do
    Omni::WorkspaceSetting.where(account_id: workspace.id).delete_all
    get '/api/omni/v1/business-info', headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['timezone']).to eq('Africa/Cairo')

    # A workspace that explicitly saved UTC keeps UTC.
    Omni::WorkspaceSetting.create!(account: workspace, timezone: 'UTC')
    get '/api/omni/v1/business-info', headers: admin_h
    expect(response.parsed_body['timezone']).to eq('UTC')

    # Admin updates timezone via PUT /business-info (any valid IANA zone accepted).
    put '/api/omni/v1/business-info', params: { timezone: 'Asia/Tokyo' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['timezone']).to eq('Asia/Tokyo')

    # Invalid zone rejected.
    put '/api/omni/v1/business-info', params: { timezone: 'Not/A_Zone' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it 'inherits workspace timezone for new shifts when omitted' do
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
    post '/api/omni/v1/reports/shifts',
         params: { name: 'Morning Shift', start_time: '09:00', end_time: '17:00', break_allowance_min: 30 },
         headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    expect(response.parsed_body.dig('shift', 'timezone')).to eq('Africa/Cairo')
  end

  it 'evaluates Africa/Cairo DST accurately on both sides of the spring-forward change' do
    schedule = { 'mode' => 'same', 'days' => Omni::WorkingHours::DAYS.index_with { { 'open' => '09:00', 'close' => '17:00' } } }
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo', work_availability: schedule)

    # Before Egypt DST (2026-04-20, UTC+2): 07:00 UTC == 09:00 Cairo (open); 06:59 UTC == 08:59 (closed).
    expect(Omni::WorkingHours.open_at?(Time.utc(2026, 4, 20, 6, 59), account: workspace)).to be(false)
    expect(Omni::WorkingHours.open_at?(Time.utc(2026, 4, 20, 7, 0), account: workspace)).to be(true)

    # After Egypt DST (2026-05-04, UTC+3): 06:00 UTC == 09:00 Cairo (open); 05:59 UTC == 08:59 (closed).
    expect(Omni::WorkingHours.open_at?(Time.utc(2026, 5, 4, 5, 59), account: workspace)).to be(false)
    expect(Omni::WorkingHours.open_at?(Time.utc(2026, 5, 4, 6, 0), account: workspace)).to be(true)
  end

  it 'G1: handles Egypt DST clock-change days themselves (2026-04-24 PeriodNotFound and 2026-10-29 AmbiguousTime)' do
    night = { 'mode' => 'same', 'days' => Omni::WorkingHours::DAYS.index_with { { 'open' => '00:00', 'close' => '23:30' } } }
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo', work_availability: night)

    tz = TZInfo::Timezone.get('Africa/Cairo')
    # 2026-04-24 00:00:00 does not exist in Cairo (clocks jump 00:00 -> 01:00+03:00 == 2026-04-23 22:00 UTC).
    expect(Omni::Shift.safe_local_to_utc(tz, Date.new(2026, 4, 24), 0, 0, 0, pick: :first)).to eq(Time.utc(2026, 4, 23, 22, 0, 0))
    # 2026-10-29 23:59:59 occurs twice (UTC+3 then UTC+2); pick: :last chooses the later UTC instant (21:59:59 UTC).
    expect(Omni::Shift.safe_local_to_utc(tz, Date.new(2026, 10, 29), 23, 59, 59, pick: :last)).to eq(Time.utc(2026, 10, 29, 21, 59, 59))

    # Audit log filters on both transition days return 200 and do not drop `from`.
    travel_to(Time.utc(2026, 4, 20, 10, 0, 0)) do
      Omni::AuditLog.record!(
        action: 'workspace.business_info_updated', actor_user_id: admin_pair[0].id,
        account_id: workspace.id, metadata: { name: 'Before Spring' }
      )
    end
    travel_to(Time.utc(2026, 10, 29, 21, 30, 0)) do
      Omni::AuditLog.record!(
        action: 'workspace.business_info_updated', actor_user_id: admin_pair[0].id,
        account_id: workspace.id, metadata: { name: 'On Fall Day' }
      )
    end

    get '/api/omni/v1/audit-logs', params: { from: '2026-04-24', to: '2026-10-29' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    names = response.parsed_body['audit_logs'].map { |r| r.dig('metadata', 'name') }
    expect(names).to include('On Fall Day')
    expect(names).not_to include('Before Spring')

    # WorkingHours.open_seconds_between does not raise on 2026-04-24 00:00 or 2026-10-29 23:30.
    expect(
      Omni::WorkingHours.open_seconds_between(Time.utc(2026, 4, 23, 21, 0), Time.utc(2026, 4, 24, 2, 0), account: workspace)
    ).to be_positive
    expect(
      Omni::WorkingHours.open_seconds_between(Time.utc(2026, 10, 29, 19, 0), Time.utc(2026, 10, 29, 22, 0), account: workspace)
    ).to be_positive
  end

  it 'G6: respects OMNI_DEFAULT_TIMEZONE for new WorkspaceSetting and Shift rows' do
    prev_tz = ENV.fetch('OMNI_DEFAULT_TIMEZONE', nil)
    ENV['OMNI_DEFAULT_TIMEZONE'] = 'Asia/Riyadh'
    other_ws = Account.create!(name: 'Riyadh Default WS')
    ws_setting = Omni::WorkspaceSetting.create!(account: other_ws)
    expect(ws_setting.timezone).to eq('Asia/Riyadh')
    shift = Omni::Shift.create!(account: other_ws, name: 'Riyadh Shift', start_time: '09:00', end_time: '17:00')
    expect(shift.timezone).to eq('Asia/Riyadh')
  ensure
    ENV['OMNI_DEFAULT_TIMEZONE'] = prev_tz
  end
end
