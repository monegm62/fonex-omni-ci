# frozen_string_literal: true

require_relative '../../../../../public_api_helper'

# Large tables, one large workspace: a page of a list, "who listens to this event?" and the next delivery
# stay on their indexes, and an event costs a workspace without webhooks one small query.
RSpec.describe 'Public API — scale', :public_api, type: :request do
  let!(:workspace) { workspace_with_api('Acme Large') }

  # Filling the tables takes longer than a request may.
  before { sql('SET LOCAL statement_timeout = 0') }

  def sql(statement)
    ActiveRecord::Base.connection.execute(statement)
  end

  def plan_of(relation)
    sql("EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) #{relation.to_sql}").map { |row| row['QUERY PLAN'] }.join("\n")
  end

  def queries_of(&)
    seen = []
    reader = ->(*, payload) { seen << payload[:sql] unless payload[:name] == 'SCHEMA' }
    ActiveSupport::Notifications.subscribed(reader, 'sql.active_record', &)
    seen
  end

  def ms_each(count, &)
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    count.times(&)
    ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000 / count).round(2)
  end

  def endpoint
    Omni::WebhookEndpoint.new(account: workspace, url: 'https://hooks.example.com/in', events: ['message.created']).tap do |webhook|
      webhook.new_secret
      webhook.save!
    end
  end

  # The first page, and one deep in the list.
  def pages(relation, deep)
    [{}, { 'cursor' => Base64.urlsafe_encode64("id:#{deep}", padding: false) }].map do |options|
      Omni::PublicApi::Page.new(relation, options.merge('limit' => 100)).relation
    end
  end

  it 'reads a page of 100 from 200,000 rows by index, first or deep' do
    # A small company whose rows are the oldest: by the primary key alone, all the others would be read first.
    small = Account.create!(name: 'Acme Small')
    { small => 20_000, workspace => 200_000 }.each do |account, rows|
      sql(<<~SQL.squish)
        INSERT INTO contacts (account_id, name, email, phone_number, created_at, updated_at)
        SELECT #{account.id}, 'Load ' || g, 'load' || g || '@example.test',
          CASE WHEN g % 10 = 0 THEN '+1555010' || lpad(g::text, 6, '0') END, now(), now() FROM generate_series(1, #{rows}) g
      SQL
    end
    inbox = web_chat(workspace)
    first = Contact.where(account_id: workspace.id).minimum(:id)
    sql(<<~SQL.squish)
      INSERT INTO conversations (account_id, inbox_id, contact_id, status, last_activity_at, created_at, updated_at)
      SELECT #{workspace.id}, #{inbox.id}, #{first} + (g % 200000), CASE WHEN g % 1000 = 0 THEN 3 WHEN g % 50 = 0 THEN 0 ELSE 1 END,
        now(), now(), now() FROM generate_series(1, 200000) g
    SQL
    sql(<<~SQL.squish)
      INSERT INTO omni.tickets (account_id, ticket_number, subject, status, priority, ticket_type, created_at, updated_at)
      SELECT #{workspace.id}, g, 'Load', CASE WHEN g % 500 = 0 THEN 'open' ELSE 'closed' END, 'low', 'inquiry', now(), now()
      FROM generate_series(1, 100000) g
    SQL
    sql('ANALYZE contacts')
    sql('ANALYZE conversations')
    sql('ANALYZE omni.tickets')

    conversations = Conversation.where(account_id: workspace.id)
    tickets = Omni::Ticket.for_account(workspace.id)
    lists = {
      'contacts' => Contact.where(account_id: workspace.id), 'contacts of a small company' => Contact.where(account_id: small.id),
      'contact by e-mail' => Contact.where(account_id: workspace.id, email: 'load77@example.test'),
      'contact by phone' => Contact.where(account_id: workspace.id, phone_number: '+1555010000070'),
      'contact by unknown phone' => Contact.where(account_id: workspace.id, phone_number: '+1555010999999'),
      'conversations' => conversations, 'snoozed conversations' => conversations.where(status: 'snoozed'),
      'conversations of a contact' => conversations.where(contact_id: first + 5),
      'tickets' => tickets, 'open tickets' => tickets.where(status: 'open'), 'tickets of a contact' => tickets.where(contact_id: first)
    }
    lists.each do |name, relation|
      pages(relation, relation.klass.minimum(:id) + 90_000).each do |page|
        plan = plan_of(page)
        time = plan[/Execution Time: ([\d.]+)/, 1].to_f
        puts "[OMNI_PUBLIC_API_LOAD] #{name}: #{time} ms, #{plan[/Index[^\n(]*/]}"
        expect(plan).not_to include('Seq Scan'), "#{name}\n#{plan}"
        # Rows of other companies, or of other statuses, are never read.
        expect(plan).not_to match(/Rows Removed by Filter: \d{3,}/), "#{name}\n#{plan}"
        expect(plan).not_to include('api_page'), "#{name}\n#{plan}" if name.include?('by phone') || name.include?('unknown phone')
        expect(time).to be < 50.0
      end
    end
  end

  it 'costs one small query for each event where nobody listens, however many deliveries are stored' do
    webhook = endpoint
    sql(<<~SQL.squish)
      INSERT INTO omni.webhook_deliveries (account_id, webhook_endpoint_id, event_id, event, status, next_attempt_at, created_at, updated_at)
      SELECT #{workspace.id}, #{webhook.id}, gen_random_uuid(), 'message.created', CASE WHEN g % 100 = 0 THEN 'pending' ELSE 'delivered' END,
        now(), now(), now() FROM generate_series(1, 200000) g
    SQL
    sql('ANALYZE omni.webhook_deliveries')
    silent = Account.create!(name: 'Acme Silent')
    conversation = conversation_in(web_chat(silent))
    seen = queries_of { message_in(conversation, 'Hello') }.grep(/webhook_/)
    expect(seen.size).to eq(1)
    asking = ms_each(500) { Omni::WebhookEndpoint.listening(silent.id, 'message.created').to_a }
    # The cheapest query there is, on the same machine at the same moment.
    by_key = ms_each(500) { Account.where(id: silent.id).to_a }
    listening = plan_of(Omni::WebhookEndpoint.listening(silent.id, 'message.created'))

    due = plan_of(webhook.deliveries.due.order(:next_attempt_at).limit(20))
    expect(due).to include('ix_omni_webhook_deliveries_due')
    log = plan_of(webhook.deliveries.order(id: :desc).limit(51))
    expect(log).not_to include('Seq Scan')
    puts "\n[OMNI_PUBLIC_API_LOAD] nobody listens: #{asking} ms an event in Ruby (a read by key: #{by_key} ms), in the database " \
         "#{listening[/Execution Time.*/]}; due: #{due[/Execution Time.*/]}; log: #{log[/Execution Time.*/]}"
    expect(asking).to be < [by_key * 4, 5.0].max
  end

  it 'stores, sends and deletes deliveries at a steady cost' do
    webhook = endpoint
    data = { 'text' => 'x' * 500 }
    storing = ms_each(500) { Omni::WebhookDelivery.record!(webhook, 'message.created', data) }
    run = Omni::WebhookRun.new(workspace.id, client: instance_double(Omni::WebhookClient, post: 200))
    sending = ms_each(1) { run.call } / 500
    expect(Omni::WebhookDelivery.where(status: 'delivered').count).to eq(500)

    sql(<<~SQL.squish)
      INSERT INTO omni.webhook_deliveries (account_id, webhook_endpoint_id, event_id, event, status, created_at, updated_at)
      SELECT #{workspace.id}, #{webhook.id}, gen_random_uuid(), 'message.created', 'delivered', now() - interval '15 days', now()
      FROM generate_series(1, 50000) g
    SQL
    Omni::WebhookDelivery.where(created_at: 1.day.ago..).delete_all
    deleting = ms_each(1) { Omni::PublicApiSweepJob.perform_now }
    expect(Omni::WebhookDelivery.count).to eq(0)
    puts "\n[OMNI_PUBLIC_API_LOAD] store #{storing} ms, send #{sending.round(2)} ms without the receiver, " \
         "delete 50,000 old rows #{deleting} ms"
    expect(sending).to be < 40.0
  end
end
