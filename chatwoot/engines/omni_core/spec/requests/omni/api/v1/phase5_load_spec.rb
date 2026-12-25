# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni Phase 5 Scale & EXPLAIN Benchmark — 200k Contacts + 50k Tickets (🟡 7)', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Phase5 Scale') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => "#{role.capitalize} Scale",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def run_explain(label, sql)
    lines = ActiveRecord::Base.connection.select_values("EXPLAIN (ANALYZE, BUFFERS) #{sql}")
    plan = lines.join("\n")
    exec_ms = plan[/Execution Time:\s+([\d.]+)\s+ms/, 1].to_f
    puts "\n[OMNI_PHASE5_EXPLAIN_#{label}_START]\n#{plan}\n[OMNI_PHASE5_EXPLAIN_#{label}_END]"
    [plan, exec_ms]
  end

  it 'keeps contacts search/tag/last-seen, tickets quick-filter/restricted-scope, and tag-counts < 100ms at 200k/50k scale' do
    sup, = provision_user(role: 'supervisor', email: 'scale5.sup@demo.local', sub: 'sub-scale5-sup')
    admin, = provision_user(role: 'admin', email: 'scale5.adm@demo.local', sub: 'sub-scale5-adm')

    Omni::WorkspaceSetting.create!(account: workspace, filter_by_assigned_workgroup: true)
    wg_a = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Scale WG Alpha', priority: 1, member_ids: [sup.id] }, actor: admin
    )
    wg_b = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Scale WG Beta', priority: 2, member_ids: [admin.id] }, actor: admin
    )

    %w[vip_tier enterprise_tier support_tier].each { |t| workspace.labels.create!(title: t, color: '#0C646E') }
    vip_tag = ActsAsTaggableOn::Tag.find_or_create_by!(name: 'vip_tier')
    ent_tag = ActsAsTaggableOn::Tag.find_or_create_by!(name: 'enterprise_tier')

    conn = ActiveRecord::Base.connection
    4.times do |chunk|
      first_g = (chunk * 50_000) + 1
      last_g = (chunk + 1) * 50_000
      conn.execute(<<~SQL.squish)
        INSERT INTO contacts (account_id, name, email, phone_number, identifier, last_activity_at, created_at, updated_at)
        SELECT #{workspace.id},
               CASE WHEN g = 199500 THEN 'Zayd Al-Mansour Needle' ELSE 'Customer ' || g END,
               CASE WHEN g = 199500 THEN 'zayd.needle@example.test' ELSE 'cust' || g || '@example.test' END,
               '+1555' || lpad(g::text, 7, '0'),
               'id-' || g,
               NOW() - ((200000 - g) || ' seconds')::interval,
               NOW() - interval '10 days',
               NOW() - interval '10 days'
        FROM generate_series(#{first_g}, #{last_g}) AS g
      SQL
    end

    conn.execute(<<~SQL.squish)
      INSERT INTO taggings (tag_id, taggable_id, taggable_type, context, created_at)
      SELECT CASE WHEN c.id % 2 = 0 THEN #{vip_tag.id} ELSE #{ent_tag.id} END,
             c.id, 'Contact', 'labels', NOW()
      FROM (SELECT id FROM contacts WHERE account_id = #{workspace.id} ORDER BY id DESC LIMIT 4000) AS c
    SQL

    conn.execute(<<~SQL.squish)
      INSERT INTO omni.tickets (
        account_id, ticket_number, subject, description_html, ticket_type, priority, status,
        workgroup_id, assignee_id, created_by_user_id, due_at, custom_attributes, created_at, updated_at
      )
      SELECT #{workspace.id},
             1000 + g,
             'Scale Ticket #' || g,
             '<p>Body</p>',
             'problem',
             CASE WHEN g % 50 = 0 THEN 'urgent' ELSE 'medium' END,
             CASE WHEN g % 20 = 0 THEN 'open' ELSE 'resolved' END,
             CASE WHEN g % 5 = 0 THEN #{wg_a.id} ELSE #{wg_b.id} END,
             #{admin.id},
             #{admin.id},
             CASE WHEN g <= 100 THEN NOW() - interval '2 days' ELSE NOW() + interval '5 days' END,
             '{}'::jsonb,
             NOW() - ((50000 - g) || ' seconds')::interval,
             NOW()
      FROM generate_series(1, 50000) AS g
    SQL

    conn.execute("SELECT gin_clean_pending_list('public.idx_omni_contacts_search_trgm')")
    conn.execute('ANALYZE contacts')
    conn.execute('ANALYZE taggings')
    conn.execute('ANALYZE omni.tickets')

    # 1. Contacts search (pg_trgm GIN) + count
    q_search = Omni::ContactQueryService.new(account: workspace, params: { q: 'zayd.needle' }).filtered_relation
    _, search_ms = run_explain('CONTACTS_SEARCH', q_search.limit(25).to_sql)
    _, search_cnt_ms = run_explain('CONTACTS_SEARCH_COUNT', "SELECT COUNT(*) FROM (#{q_search.except(:order).to_sql}) AS sub")

    # 2. Contacts filter by tag + count
    q_tag = Omni::ContactQueryService.new(account: workspace, params: { tag: 'vip_tier' }).filtered_relation
    _, tag_ms = run_explain('CONTACTS_BY_TAG', q_tag.limit(25).to_sql)
    _, tag_cnt_ms = run_explain('CONTACTS_BY_TAG_COUNT', "SELECT COUNT(*) FROM (#{q_tag.except(:order).to_sql}) AS sub")

    # 3. Contacts sort by last_activity_at DESC NULLS LAST + total count
    q_seen = Omni::ContactQueryService.new(account: workspace, params: { sort_by: 'last_activity_at', sort_dir: 'desc' }).filtered_relation
    _, seen_ms = run_explain('CONTACTS_LAST_SEEN', q_seen.limit(25).to_sql)
    _, seen_cnt_ms = run_explain('CONTACTS_TOTAL_COUNT', "SELECT COUNT(*) FROM contacts WHERE account_id = #{workspace.id}")

    # 4. Tickets list with quick filter (overdue)
    q_tkt_quick = Omni::TicketQueryService.new(
      account: workspace, user: admin, role: 'admin', params: { quick_filter: 'overdue' }
    ).filtered_relation
    _, tkt_quick_ms = run_explain('TICKETS_QUICK_FILTER', q_tkt_quick.limit(25).to_sql)

    # 5. Tickets list with restricted-supervisor scope
    q_tkt_sup = Omni::TicketQueryService.new(
      account: workspace, user: sup, role: 'supervisor', params: {}
    ).filtered_relation
    _, tkt_sup_ms = run_explain('TICKETS_RESTRICTED_SUP', q_tkt_sup.limit(25).to_sql)

    # 6. Grouped tag-count query over 200k contacts
    tag_rel = Omni::ContactTagService.new(account: workspace, user: admin).tag_counts_relation([vip_tag.id, ent_tag.id])
    _, tag_counts_ms = run_explain('TAG_COUNTS', tag_rel.select('taggings.tag_id, COUNT(*)').to_sql)

    puts "[OMNI_PHASE5_LOAD_SUMMARY] search=#{search_ms}ms search_cnt=#{search_cnt_ms}ms " \
         "tag=#{tag_ms}ms tag_cnt=#{tag_cnt_ms}ms seen=#{seen_ms}ms total_cnt=#{seen_cnt_ms}ms " \
         "tkt_quick=#{tkt_quick_ms}ms tkt_sup=#{tkt_sup_ms}ms tag_counts=#{tag_counts_ms}ms"

    [search_ms, search_cnt_ms, tag_ms, tag_cnt_ms, seen_ms, seen_cnt_ms, tkt_quick_ms, tkt_sup_ms, tag_counts_ms].each do |ms|
      expect(ms).to be < 100.0
    end
  end
end
