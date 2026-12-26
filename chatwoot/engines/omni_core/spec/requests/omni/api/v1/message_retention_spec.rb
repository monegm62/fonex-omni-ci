# frozen_string_literal: true

require_relative '../../../../omni_privacy_helper'

RSpec.describe 'Omni API v1: how long messages are kept', type: :request do
  include_context 'with privacy requests'
  include_context 'with an installation owner'

  let(:url) { '/api/omni/v1/message-retention' }
  let(:cleanup_url) { '/api/omni/v1/installation/message-cleanup' }

  def body = response.parsed_body

  def set(months, headers: admin_h)
    put url, params: { months: months }, headers: headers, as: :json
    body['message_retention']
  end

  it 'gives every company of today 24 months, and only an Admin sees or changes it' do
    get url, headers: admin_h
    expect(body['message_retention']).to include('months' => 24, 'pending_months' => nil, 'on' => false,
                                                 'choices' => [3, 6, 12, 24, 36, 60, 0])

    %w[supervisor agent collaborator].each do |role|
      headers = member_headers("#{role}@demo.local", role)
      [[:get, url], [:get, "#{url}/preview"], [:put, url], [:delete, "#{url}/pending"]].each do |verb, path|
        public_send(verb, path, params: { months: 3 }, headers: headers, as: :json)
        expect(response).to have_http_status(:forbidden), "#{role} #{verb} #{path}"
      end
    end
    expect(Omni::MessageRetention.find_by(account_id: workspace.id).months).to eq(24)
  end

  it 'starts a shorter time after seven days and lets the Admin take it back until then' do
    freeze_time do
      expect(set(12)).to include('months' => 24, 'pending_months' => 12, 'pending_at' => 7.days.from_now.iso8601)
      expect(Omni::AuditLog.last).to have_attributes(action: 'message_retention.changed',
                                                     metadata: include('from_months' => 24, 'to_months' => 12))
    end

    delete "#{url}/pending", headers: admin_h
    expect(body['message_retention']).to include('months' => 24, 'pending_months' => nil)
    expect(Omni::AuditLog.last.action).to eq('message_retention.taken_back')

    set(12)
    travel 8.days
    admin_h = person_headers('admin@demo.local', workspace_id: workspace.id, 'name' => 'Admin Demo')
    get url, headers: admin_h
    expect(body['message_retention']).to include('months' => 12, 'pending_months' => nil)
    delete "#{url}/pending", headers: admin_h
    expect([response.status, body['error']]).to eq([422, 'nothing_to_take_back'])
  end

  it 'applies a longer time or no limit at once, and a time from "no limit" after seven days' do
    set(12)
    expect(set(36)).to include('months' => 36, 'pending_months' => nil)
    expect(set(0)).to include('months' => 0, 'pending_months' => nil)
    expect(set(60)).to include('months' => 0, 'pending_months' => 60)
    expect(set(0)).to include('months' => 0, 'pending_months' => nil)
  end

  it 'refuses any other number, and says how many messages are older' do
    [1, 25, -3, 'x', nil].each do |months|
      set(months)
      expect([response.status, body['error']]).to eq([422, 'invalid_months'])
    end
    create(:message, account: workspace, inbox: whatsapp.inbox).update_columns(created_at: 13.months.ago)
    { 12 => 1, 24 => 0, 0 => 0 }.each do |months, count|
      get "#{url}/preview", params: { months: months }, headers: admin_h
      expect(body).to eq('messages' => count)
    end
  end

  describe 'the switch of the installation' do
    def turn(on, seen: nil, headers: owner_headers)
      put cleanup_url, params: { on: on, seen: seen }, headers: headers, as: :json
      body
    end

    it 'belongs to the owner, not to an Admin of a company' do
      turn(true, seen: 0, headers: admin_h)
      expect(response).to have_http_status(:forbidden)
      get cleanup_url, headers: admin_h
      expect(response).to have_http_status(:forbidden)
      expect(Omni::Installation.message_cleanup_on?).to be(false)
    end

    # As the nightly walk leaves it.
    def counted!(**over)
      night = Time.zone.today
      Omni::MessageRetention.for_account(workspace.id).update!(
        { found: 1200, found_at: Time.current, walked_night: night, walk_night: night, walk_months: 24, walk_deletes: false }.merge(over)
      )
    end

    it 'is refused with numbers that no longer say what would go' do
      workspace.update_columns(created_at: 1.month.ago)
      # Counted with 24 months; since then a shorter time has started.
      counted!(found: 0, pending_months: 3, pending_at: 1.hour.ago)
      expect(turn(true, seen: 0)['error']).to eq('not_counted')
      # Old, counted while it was on, or a count that is running.
      [{ found_at: 60.days.ago }, { found_at: 37.hours.ago }, { walk_deletes: true }, { walked_night: 1.day.ago.to_date }].each do |over|
        counted!(pending_months: nil, pending_at: nil, **over)
        expect(turn(true, seen: 1200)['error']).to eq('not_counted'), over.inspect
      end
      expect(Omni::Installation.message_cleanup_on?).to be(false)
    end

    it 'shows a shorter time that waits, a company whose clean-up fails, and files that could not be deleted' do
      workspace.update_columns(created_at: 1.month.ago)
      freeze_time do
        counted!(pending_months: 3, pending_at: 2.days.from_now, walked_night: Date.new(2026, 12, 20), failed_night: Date.new(2026, 12, 22))
        blob = ActiveStorage::Blob.create_and_upload!(io: StringIO.new('demo'), filename: 'a.txt')
        Omni::LeftFile.create!(blob_id: blob.id, account_id: workspace.id, attempts: 2)
        get cleanup_url, headers: owner_headers
        expect(body['message_cleanup']['workspaces']).to eq(
          [{ 'id' => workspace.id, 'name' => workspace.name, 'months' => 24, 'messages' => 1200, 'pending_months' => 3,
             'pending_at' => 2.days.from_now.iso8601, 'failing' => true, 'last_good_night' => '2026-12-20', 'left_files' => 1 }]
        )
      end
    end

    it 'is refused before everything was counted, and without the number that was shown' do
      workspace.update_columns(created_at: 1.month.ago)
      expect(turn(true, seen: 0)['error']).to eq('not_counted')

      counted!
      get cleanup_url, headers: owner_headers
      expect(body['message_cleanup']).to include('on' => false, 'counted' => true, 'messages' => 1200,
                                                 'workspaces' => [include('name' => workspace.name, 'months' => 24, 'messages' => 1200)])
      expect(turn(true)['error']).to eq('numbers_changed')
      expect(turn(true, seen: 1100)['error']).to eq('numbers_changed')
      expect(Omni::Installation.message_cleanup_on?).to be(false)

      expect(turn(true, seen: 1200)['message_cleanup']).to include('on' => true)
      expect(Omni::AuditLog.last).to have_attributes(action: 'installation.message_cleanup_on', metadata: include('messages' => 1200))
      expect(turn(false)['message_cleanup']).to include('on' => false)
    end
  end
end
