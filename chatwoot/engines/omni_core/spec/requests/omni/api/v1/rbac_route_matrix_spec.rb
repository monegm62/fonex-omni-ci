# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Every Omni API route with the roles it answers 403 to (Phase 11). The table is
# checked against Omni::Engine.routes, so a new route fails here until listed.
RSpec.describe 'Omni API v1 — RBAC route matrix', type: :request do
  # Roles answered 403, by the lowest role a route accepts.
  any_member = []
  agent_up = %w[collaborator]
  supervisor_up = %w[collaborator agent]
  admin_only = %w[collaborator agent supervisor]
  # The installation owner's routes: no workspace role opens them.
  nobody = %w[collaborator agent supervisor admin]

  # "verb:/path as the router spells it" (resources add PUT beside PATCH).
  matrix = {
    nobody => %w[
      get:/installation/workspaces post:/installation/workspaces patch:/installation/workspaces/:id
      post:/installation/workspaces/:id/admin-invitations put:/installation/maintenance put:/installation/support
      get:/installation/mail-server put:/installation/mail-server post:/installation/mail-server/test
      get:/installation/licence put:/installation/licence
      get:/installation/message-cleanup put:/installation/message-cleanup
      get:/installation/backup put:/installation/backup/place post:/installation/backup/place/test put:/installation/backup/place/host
      put:/installation/backup/emails post:/installation/backup/emails/test put:/installation/backup/password
    ],
    any_member => %w[
      get:/health get:/system-health get:/me patch:/me/preferences post:/auth/logout get:/workspaces
      get:/maintenance
      get:/me/invitations post:/me/invitations/claim post:/me/invitations/:id/accept post:/me/invitations/:id/reject
      get:/business-info/logo
      get:/agent-state patch:/agent-state post:/agent-state/heartbeat get:/agent-state-logs
      get:/inbox/conversations get:/inbox/conversations/:id
      post:/inbox/conversations/:id/join post:/inbox/conversations/:id/transfer
      post:/inbox/conversations/:id/snooze post:/inbox/conversations/:id/unsnooze
      post:/inbox/conversations/:id/resolve post:/inbox/conversations/:id/reopen
      put:/inbox/conversations/:id/labels post:/inbox/conversations/:id/mark-read
      get:/inbox/conversations/:id/export get:/inbox/conversations/:id/troubleshoot
      get:/inbox/conversations/:id/flows-audit get:/inbox/conversations/:id/flow-runs/:run_id
      get:/inbox/conversations/:id/sessions get:/inbox/conversations/:id/attachments
      patch:/inbox/conversations/:id/contact post:/inbox/conversations/:id/messages
      post:/inbox/conversations/:id/templates post:/inbox/conversations/:id/typing
      get:/inbox/conversations/:id/mentionable-members get:/mentions post:/mentions/read
      get:/tickets post:/tickets get:/tickets/:id patch:/tickets/:id put:/tickets/:id delete:/tickets/:id
      get:/tickets/options post:/tickets/uploads post:/tickets/:id/attachments delete:/tickets/:id/attachments/:attachment_id
      get:/tickets/saved-filters post:/tickets/saved-filters patch:/tickets/saved-filters/:id delete:/tickets/saved-filters/:id
      get:/contacts get:/contacts/:id get:/contacts/:id/marketing get:/contact-tags get:/faqs get:/faqs/:id
      get:/push-subscriptions/vapid-key post:/push-subscriptions delete:/push-subscriptions
    ],
    agent_up => %w[
      get:/help-center get:/help-categories get:/help-articles get:/help-articles/:id
      get:/channels get:/channels/:id/comments get:/channels/:id/templates get:/language-settings
      get:/livechat-settings get:/workgroups get:/queue-entries get:/canned-responses get:/reports/home-summary
      get:/macros get:/macros/options post:/macros patch:/macros/:id put:/macros/:id delete:/macros/:id
      post:/inbox/conversations/:id/macros/:macro_id/run
      get:/inbox/conversations/:id/transfer-agents
      get:/custom-field-templates get:/custom-field-templates/:id get:/faqs/export get:/tickets/export
      post:/contacts patch:/contacts/:id put:/contacts/:id delete:/contacts/:id
      post:/contacts/:id/notes delete:/contacts/:id/notes/:note_id put:/contacts/:id/marketing
      post:/social-comments/:id/reply post:/social-comments/:id/reply-dm
      post:/inbox/conversations/:id/messages/:message_id/retry-attachment
      post:/inbox/outbound/email post:/inbox/outbound/whatsapp-template
      put:/inbox/conversations/:id/sentiment
      get:/inbox/conversations/:id/products post:/inbox/conversations/:id/products
    ],
    supervisor_up => %w[
      post:/inbox/conversations/:conversation_id/mute-post delete:/inbox/conversations/:conversation_id/mute-post
      get:/help-reports post:/help-categories patch:/help-categories/:id put:/help-categories/:id delete:/help-categories/:id
      post:/help-articles patch:/help-articles/:id put:/help-articles/:id delete:/help-articles/:id
      get:/help-articles/:id/versions post:/help-articles/:id/versions/:version_id/restore
      post:/help-articles/images post:/help-articles/from-faq
      get:/agent-states post:/agent-states/:user_id/set-offline
      get:/contacts/:id/duplicates post:/contacts/:id/duplicates/reject
      get:/contacts/:id/merge-preview post:/contacts/:id/merge
      post:/canned-responses patch:/canned-responses/:id put:/canned-responses/:id delete:/canned-responses/:id
      post:/contact-tags patch:/contact-tags/:id put:/contact-tags/:id delete:/contact-tags/:id
      get:/contacts/export post:/contacts/import get:/contacts/imports/:id patch:/conversation-insights/:conversation_id
      post:/faqs patch:/faqs/:id put:/faqs/:id delete:/faqs/:id post:/faqs/import
      patch:/livechat-settings post:/livechat-settings/not-ready-reasons delete:/livechat-settings/not-ready-reasons/:id
      post:/livechat-settings/labels delete:/livechat-settings/labels/:id
      get:/monitor/overview get:/monitor/workgroups get:/monitor/members get:/monitor/interactions
      post:/monitor/interactions/:id/resolve post:/monitor/interactions/:id/transfer
      get:/routing-rules post:/routing-rules patch:/routing-rules/:id delete:/routing-rules/:id post:/routing/dispatch
      post:/social-comments/:id/toggle-hide delete:/social-comments/:id
      get:/workgroups/:id post:/workgroups patch:/workgroups/:id put:/workgroups/:id delete:/workgroups/:id
      get:/workgroups/:id/hours put:/workgroups/:id/hours get:/workspace-members
      get:/reports/catalog get:/reports/live-performance get:/reports/historical-performance get:/reports/csat
      get:/reports/agents-adherence get:/reports/text-search get:/reports/sales-insights get:/reports/conversations-labels
      get:/reports/ads get:/reports/agents/activity get:/reports/agents/performance get:/reports/:slug/export get:/reports/sla
      get:/reports/shifts post:/reports/shifts patch:/reports/shifts/:id delete:/reports/shifts/:id
      get:/reports/shift-schedules post:/reports/shift-schedules delete:/reports/shift-schedules/:id
    ],
    admin_only => %w[
      get:/store-events get:/store-events/log post:/store-events/test post:/store-events/connections
      patch:/store-events/connections/:id delete:/store-events/connections/:id put:/store-events/rules/:event_type
      post:/store-events/cancel-queued post:/store-events/connections/:id/secret
      get:/sla put:/sla/settings put:/sla/order post:/sla/policies patch:/sla/policies/:id delete:/sla/policies/:id
      get:/audit-logs get:/audit-logs/export
      get:/privacy-requests post:/privacy-requests get:/privacy-requests/subject get:/privacy-requests/subjects
      get:/privacy-requests/holds get:/privacy-requests/:id/download post:/privacy-requests/:id/retry
      put:/privacy-holds/:contact_id delete:/privacy-holds/:contact_id
      get:/message-retention get:/message-retention/preview put:/message-retention delete:/message-retention/pending
      get:/invitations post:/invitations patch:/invitations/:id put:/invitations/:id delete:/invitations/:id
      post:/invitations/:id/resend
      get:/members patch:/members/:id put:/members/:id delete:/members/:id
      get:/capacity-settings put:/capacity-settings get:/channels/health
      get:/mail-server put:/mail-server post:/mail-server/test
      patch:/workspaces/:id/branding patch:/workspaces/:id/timezone
      patch:/workspaces/:id/not-ready-thresholds patch:/workspaces/:id/csat-goal
      get:/business-info put:/business-info post:/business-info/logo
      post:/campaigns/audience-uploads get:/campaigns post:/campaigns get:/campaigns/:id get:/campaigns/:id/recipients
      post:/campaigns/:id/cancel post:/campaigns/:id/resume put:/campaign-opt-outs delete:/campaign-recipients/by-number
      get:/channels/:id post:/channels patch:/channels/:id put:/channels/:id delete:/channels/:id
      post:/channels/:id/rotate-hmac post:/channels/:id/sync-templates post:/channels/:id/subscribe-webhook
      get:/comment-rules post:/comment-rules patch:/comment-rules/:id put:/comment-rules/:id delete:/comment-rules/:id
      get:/comment-rules/runs get:/comment-rules/posts post:/comment-rules/posts
      get:/channels/:channel_id/muted-posts post:/channels/:channel_id/muted-posts delete:/channels/:channel_id/muted-posts/:id
      get:/channels/:id/messaging-limit
      get:/channels/:id/catalogue put:/channels/:id/catalogue patch:/channels/:id/catalogue delete:/channels/:id/catalogue
      post:/custom-field-templates patch:/custom-field-templates/:id put:/custom-field-templates/:id
      delete:/custom-field-templates/:id
      patch:/language-settings post:/reports/sales-api-key post:/sales-orders patch:/help-center
      get:/public-api put:/public-api/settings get:/public-api/openapi post:/public-api/keys delete:/public-api/keys/:id
      post:/public-api/webhooks patch:/public-api/webhooks/:id delete:/public-api/webhooks/:id
      post:/public-api/webhooks/:id/rotate-secret post:/public-api/webhooks/:id/test get:/public-api/webhooks/:id/deliveries
    ]
  }

  # Not user-role routes: service token, Meta signature, website visitor, a signed survey link, an invitation token
  # or a key of the public API (its own matrix is in public/v1/permissions_spec.rb).
  outside_roles = %r{\A[a-z]*:/(internal/|public/|v1/webhooks/|v1/widget/|v1/csat-survey\z|v1/invitation-links/|v1/help-images/|help/)}

  # Enough params to reach the role check where input is validated before it.
  queries = {
    'post:/inbox/outbound/email' => 'to_email=matrix@demo.local',
    'post:/inbox/outbound/whatsapp-template' => 'phone_number=%2B201234567890'
  }

  let!(:workspace) { Account.create!(name: 'Acme RBAC Matrix') }
  let(:role_headers) { %w[collaborator agent supervisor admin].index_with { |role| headers_for_role(role) } }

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

  def url_for_entry(entry, query)
    verb, path = entry.split(':', 2)
    path = path.sub('/workspaces/:id', "/workspaces/#{workspace.id}")
               .sub(':slug', 'live-performance')
               .sub(':run_id', '00000000-0000-0000-0000-000000000000')
               .gsub(/:\w+/, '999999')
    [verb.to_sym, ["/api/omni/v1#{path}", query].compact.join('?')]
  end

  def status_of(entry, headers, query = nil)
    verb, url = url_for_entry(entry, query)
    public_send(verb, url, headers: headers)
    response.status
  end

  it 'lists every route of the engine' do
    routed = Omni::Engine.routes.routes.map { |r| "#{r.verb.downcase}:#{r.path.spec.to_s.delete_suffix('(.:format)')}" }
    routed = routed.grep_v(outside_roles).map { |entry| entry.sub(':/v1/', ':/') }
    listed = matrix.values.flatten

    expect(routed.uniq - listed).to be_empty, "routes missing from the matrix: #{(routed - listed).join(', ')}"
    expect(listed - routed).to be_empty, "matrix entries without a route: #{(listed - routed).join(', ')}"
    expect(listed).to eq(listed.uniq)
  end

  it 'answers 403 to exactly the listed roles' do
    wrong = role_headers.flat_map do |role, headers|
      matrix.flat_map do |denied, entries|
        entries.filter_map do |entry|
          status = status_of(entry, headers, queries[entry])
          "#{role} #{entry}: HTTP #{status}" unless (status == 403) == denied.include?(role)
        end
      end
    end

    expect(wrong).to eq([])
  end

  it 'answers investigate mode to Supervisor and above only' do
    role_headers.each do |role, headers|
      status = status_of('get:/inbox/conversations', headers, 'mode=investigate')
      expect(status == 403).to eq(supervisor_up.include?(role)), "#{role}: HTTP #{status}"
    end
  end

  # These routes look the record up first, so the 404 above says nothing about the role.
  it 'forbids a Collaborator to act on a conversation or delete a ticket inside their own scope' do
    collab_h = role_headers['collaborator']
    collab = User.find_by!(email: 'matrix.collaborator@demo.local')
    inbox = create(:inbox, account: workspace)
    InboxMember.create!(inbox: inbox, user: collab)
    workgroup = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Matrix WG', priority: 1, inbox_ids: [inbox.id], member_ids: [collab.id] }
    )
    conv = create(:conversation, account: workspace, inbox: inbox, team_id: workgroup.chatwoot_team_id)
    ticket = Omni::Ticket.create!(account: workspace, subject: 'Matrix', workgroup: workgroup, created_by_user: collab)
    base = "/api/omni/v1/inbox/conversations/#{conv.id}"

    get base, headers: collab_h
    expect(response).to have_http_status(:ok)

    %w[join transfer snooze unsnooze resolve reopen mark-read templates products].each do |action|
      post "#{base}/#{action}", headers: collab_h
      expect(response).to have_http_status(:forbidden), "#{action}: HTTP #{response.status}"
    end
    put "#{base}/labels", headers: collab_h
    expect(response).to have_http_status(:forbidden)
    patch "#{base}/contact", headers: collab_h
    expect(response).to have_http_status(:forbidden)
    post "#{base}/messages", params: { mode: 'message', content: 'no' }, headers: collab_h
    expect(response).to have_http_status(:forbidden)
    post "#{base}/messages", params: { mode: 'whisper', content: 'no' }, headers: collab_h
    expect(response).to have_http_status(:forbidden)
    post "#{base}/messages", params: { mode: 'note', content: 'yes' }, headers: collab_h
    expect(response).to be_successful
    get "#{base}/export", headers: collab_h
    expect(response).to have_http_status(:forbidden)
    delete "/api/omni/v1/tickets/#{ticket.id}", headers: collab_h
    expect(response).to have_http_status(:forbidden)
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
