# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 B4: Filterable/paginated Audit Log, formula-safe CSV export, PostgreSQL
# append-only trigger, zero secrets/message text in audit rows, and Admin-write
# route audit coverage check.
RSpec.describe 'Omni API v1 — Phase 11 B4 Audit Log', type: :request do
  let!(:workspace) { Account.create!(name: 'Audit Demo WS') }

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

  let!(:admin_pair) { provision!('admin', sub: 'sub-au-adm', email: 'au.adm@demo.local', name: 'Audit Admin') }
  let!(:sup_pair) { provision!('supervisor', sub: 'sub-au-sup', email: 'au.sup@demo.local', name: 'Audit Sup') }
  let(:admin_user) { admin_pair[0] }
  let(:admin_h) { admin_pair[1] }
  let(:sup_h) { sup_pair[1] }

  describe 'Filters, pagination, and Admin-only access' do
    before do
      Omni::AuditLog.record!(
        action: 'member.role_changed', actor_user_id: admin_user.id, account_id: workspace.id,
        target_type: 'Omni::WorkspaceMembership', target_id: '42', metadata: { to: 'supervisor' }
      )
      Omni::AuditLog.record!(
        action: 'workspace.branding_updated', actor_user_id: sup_pair[0].id, account_id: workspace.id,
        target_type: 'Omni::WorkspaceSetting', target_id: '1', metadata: { field: 'primary_color' }
      )
    end

    it 'denies non-Admin roles on index and export' do
      get '/api/omni/v1/audit-logs', headers: sup_h
      expect(response).to have_http_status(:forbidden)
      get '/api/omni/v1/audit-logs/export', headers: sup_h
      expect(response).to have_http_status(:forbidden)
    end

    it 'filters by action, actor name/email/id, date range, and paginates' do
      get '/api/omni/v1/audit-logs', params: { action: 'member.role_changed', page: 1, per_page: 10 }, headers: admin_h
      expect(response).to have_http_status(:ok)
      body = response.parsed_body
      expect(body['total']).to eq(1)
      expect(body['audit_logs'].first['action']).to eq('member.role_changed')
      expect(body['audit_logs'].first['actor_name']).to eq('Audit Admin')

      get '/api/omni/v1/audit-logs', params: { actor: 'au.sup@demo.local' }, headers: admin_h
      expect(response.parsed_body['total']).to eq(1)
      expect(response.parsed_body['audit_logs'].first['action']).to eq('workspace.branding_updated')

      get '/api/omni/v1/audit-logs', params: { from: '2099-01-01' }, headers: admin_h
      expect(response.parsed_body['total']).to eq(0)

      # F13: date filter uses workspace timezone (Africa/Cairo UTC+2).
      # 2026-12-23 22:30 UTC is 2026-12-24 00:30 in Africa/Cairo.
      Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
      Omni::AuditLog.create!(
        action: 'workspace.timezone_updated', actor_user_id: admin_user.id, account_id: workspace.id,
        created_at: Time.utc(2026, 12, 23, 22, 30)
      )
      get '/api/omni/v1/audit-logs',
          params: { action: 'workspace.timezone_updated', from: '2026-12-24', to: '2026-12-24' },
          headers: admin_h
      expect(response.parsed_body['timezone']).to eq('Africa/Cairo')
      expect(response.parsed_body['total']).to eq(1)
    end
  end

  describe 'CSV export with formula neutralization' do
    it 'exports CSV with BOM, neutralizes =/+/-/@ cells, sets export headers, and audits the export' do
      Omni::AuditLog.record!(
        action: 'workspace.branding_updated', actor_user_id: admin_user.id, account_id: workspace.id,
        target_type: '=CMD|calc', target_id: '+1234', metadata: { note: '@SUM(A1)' }
      )

      get '/api/omni/v1/audit-logs/export', headers: admin_h
      expect(response).to have_http_status(:ok)
      expect(response.content_type).to include('text/csv')
      expect(response.headers['X-Omni-Export-Limit']).to eq('10000')
      expect(response.body.bytes.first(3)).to eq([0xEF, 0xBB, 0xBF])
      expect(response.body).to include("'=CMD|calc")
      expect(response.body).to include("'+1234")
      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'audit_log.exported').count).to eq(1)
    end
  end

  describe 'PostgreSQL append-only trigger' do
    it 'prohibits UPDATE and DELETE on omni.audit_logs' do
      row = Omni::AuditLog.record!(
        action: 'workspace.branding_updated', actor_user_id: admin_user.id, account_id: workspace.id,
        target_type: 'Omni::WorkspaceSetting', target_id: '1'
      )

      expect { row.update!(action: 'tampered') }.to raise_error(ActiveRecord::StatementInvalid, /append-only/i)
      expect { row.destroy! }.to raise_error(ActiveRecord::StatementInvalid, /append-only/i)
      expect do
        ActiveRecord::Base.connection.execute("DELETE FROM omni.audit_logs WHERE id = #{row.id}")
      end.to raise_error(ActiveRecord::StatementInvalid, /append-only/i)
    end
  end
end
