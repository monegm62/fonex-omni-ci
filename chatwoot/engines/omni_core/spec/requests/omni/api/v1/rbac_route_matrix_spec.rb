# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 P11.2 snapshot: walks Omni API v1 routes for agent, supervisor, and
# admin to lock down today's exact 403 vs non-403 answers before refactoring
# Omni::Rbac to a permission matrix and adding Collaborator.
RSpec.describe 'Omni API v1 — P11.2 RBAC route matrix snapshot', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme RBAC Matrix') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def headers_for_role(role)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-matrix-#{role}",
      'email' => "matrix.#{role}@demo.local",
      'name' => "Matrix #{role.capitalize}",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: headers
    expect(response).to have_http_status(:ok)
    headers
  end

  let(:role_headers) do
    {
      'agent' => headers_for_role('agent'),
      'supervisor' => headers_for_role('supervisor'),
      'admin' => headers_for_role('admin')
    }
  end

  def hit(method, path, headers)
    public_send(method, path, headers: headers)
    response.status
  end

  # [method, path, forbidden_roles]
  def admin_routes
    %w[
      get:/audit-logs get:/members post:/members patch:/members/999999 delete:/members/999999
      post:/campaigns/audience-uploads get:/campaigns post:/campaigns get:/campaigns/999999
      get:/campaigns/999999/recipients post:/campaigns/999999/cancel post:/campaigns/999999/resume
      put:/campaign-opt-outs delete:/campaign-recipients/by-number
      get:/channels/999999 post:/channels patch:/channels/999999 delete:/channels/999999
      post:/channels/999999/rotate-hmac post:/channels/999999/sync-templates get:/channels/999999/messaging-limit
      post:/custom-field-templates patch:/custom-field-templates/999999 delete:/custom-field-templates/999999
      patch:/language-settings post:/reports/sales-api-key
    ].map { |entry| [*entry.split(':', 2), %w[agent supervisor]] }
  end

  def supervisor_core_routes
    %w[
      get:/agent-states post:/agent-states/999999/set-offline
      post:/canned-responses patch:/canned-responses/999999 delete:/canned-responses/999999
      post:/contact-tags patch:/contact-tags/999999 delete:/contact-tags/999999
      get:/contacts/export get:/contacts/imports/999999 patch:/conversation-insights/999999
      post:/faqs patch:/faqs/999999 delete:/faqs/999999 post:/faqs/import
      patch:/livechat-settings post:/livechat-settings/not-ready-reasons
      delete:/livechat-settings/not-ready-reasons/999999
      post:/livechat-settings/labels delete:/livechat-settings/labels/999999
      get:/monitor/overview get:/monitor/workgroups get:/monitor/members get:/monitor/interactions
      post:/monitor/interactions/999999/resolve post:/monitor/interactions/999999/transfer
      get:/routing-rules post:/routing-rules patch:/routing-rules/999999 delete:/routing-rules/999999
      post:/routing/dispatch post:/social-comments/999999/toggle-hide delete:/social-comments/999999
      get:/workgroups/999999 post:/workgroups patch:/workgroups/999999 delete:/workgroups/999999
      get:/workspace-members get:/inbox/conversations?mode=investigate
    ].map { |entry| [*entry.split(':', 2), %w[agent]] }
  end

  def supervisor_report_routes
    %w[
      get:/reports/catalog get:/reports/live-performance get:/reports/historical-performance
      get:/reports/csat get:/reports/agents-adherence get:/reports/text-search get:/reports/sales-insights
      get:/reports/conversations-labels get:/reports/agents/activity get:/reports/agents/performance
      get:/reports/live-performance/export get:/reports/shifts post:/reports/shifts
      patch:/reports/shifts/999999 delete:/reports/shifts/999999
      get:/reports/shift-schedules post:/reports/shift-schedules delete:/reports/shift-schedules/999999
    ].map { |entry| [*entry.split(':', 2), %w[agent]] }
  end

  def agent_routes
    %w[
      get:/me get:/workspaces get:/channels get:/channels/999999/templates
      get:/language-settings get:/livechat-settings get:/workgroups get:/queue-entries
      get:/agent-state get:/agent-state-logs get:/inbox/conversations
      get:/tickets get:/tickets/options get:/tickets/export get:/tickets/saved-filters
      get:/contacts get:/contact-tags get:/faqs get:/faqs/export
      get:/custom-field-templates get:/canned-responses get:/reports/home-summary
      get:/push-subscriptions/vapid-key
    ].map { |entry| [*entry.split(':', 2), []] }
  end

  def routes_matrix
    (admin_routes + supervisor_core_routes + supervisor_report_routes + agent_routes).map do |m, p, denied|
      [m.to_sym, "/api/omni/v1#{p}", denied]
    end
  end

  it 'preserves exact 403 vs non-403 answers for agent, supervisor, and admin' do
    %w[agent supervisor admin].each do |role|
      hdrs = role_headers[role]
      routes_matrix.each do |method, path, forbidden_roles|
        status = hit(method, path, hdrs)
        expected_forbidden = forbidden_roles.include?(role)
        expect(status == 403).to eq(expected_forbidden),
                                 "#{role} #{method.to_s.upcase} #{path}: expected forbidden=#{expected_forbidden}, got HTTP #{status}"
      end

      %w[branding timezone not-ready-thresholds csat-goal].each do |suffix|
        status = hit(:patch, "/api/omni/v1/workspaces/#{workspace.id}/#{suffix}", hdrs)
        expect(status == 403).to eq(role != 'admin'),
                                 "#{role} PATCH /workspaces/:id/#{suffix}: got HTTP #{status}"
      end
    end
  end

  it 'preserves the 8 existing permission keys returned by Omni::Rbac.permissions_for' do
    expect(Omni::Rbac.permissions_for('agent')).to include(
      home: true, service_desk: true, supervisor_hub: false, agentic_ai: false,
      setup: false, organization: false, manage_branding: false, view_audit_logs: false
    )
    expect(Omni::Rbac.permissions_for('supervisor')).to include(
      home: true, service_desk: true, supervisor_hub: true, agentic_ai: false,
      setup: false, organization: false, manage_branding: false, view_audit_logs: false
    )
    expect(Omni::Rbac.permissions_for('admin')).to include(
      home: true, service_desk: true, supervisor_hub: true, agentic_ai: true,
      setup: true, organization: true, manage_branding: true, view_audit_logs: true
    )
  end
end
