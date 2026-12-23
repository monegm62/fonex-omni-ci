# frozen_string_literal: true

require 'benchmark'
require_relative '../../../omni_spec_helper'

RSpec.describe 'Sales Insights campaign_ref exposure (S5.5)', type: :request do
  let!(:account) { Account.create!(name: 'Sales Camp WS') }
  let!(:other_account) { Account.create!(name: 'Sales Camp Other WS') }
  let!(:web_channel) { Channel::WebWidget.create!(account: account, website_url: 'https://sales-camp.example.test') }
  let!(:inbox) { Inbox.create!(account: account, name: 'Sales Web', channel: web_channel) }
  let!(:contact) { Contact.create!(account: account, name: 'Sales Buyer') }
  let!(:contact_inbox) { ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.uuid) }
  let!(:admin) do
    u = User.create!(name: 'Sales Admin', email: 'sales.camp@demo.local', password: 'Password123!', display_name: 'Sales Admin')
    AccountUser.create!(account: account, user: u, role: :administrator)
    Omni::WorkspaceMembership.create!(account: account, user: u, role: 'admin')
    u
  end
  let!(:admin_headers) do
    sub = 'sub-sales-camp-adm'
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => admin.email, 'name' => admin.name,
                                          'omni_roles' => ['omni_admin'])
    Omni::OidcIdentity.create!(issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: sub,
                               user: admin, omni_role: 'admin', last_synced_at: Time.current)
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => account.id.to_s }
  end

  it 'keeps the exact column list and order of analytics.sales_fact' do
    cols = ActiveRecord::Base.connection.select_values(<<~SQL.squish)
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'analytics' AND table_name = 'sales_fact'
      ORDER BY ordinal_position
    SQL
    expect(cols).to eq(%w[
                         account_id order_id external_order_id source_platform status currency amount_cents
                         campaign_ref ordered_at conversation_id display_id inbox_id channel_name platform
                         workgroup_id workgroup_name agent_id agent_name contact_id contact_name conversation_labels
                       ])
  end

  it 'exposes conversation campaign_id as campaign_ref in sales_fact and insights_branch without overriding explicit order refs' do
    now = Time.current.change(usec: 0)
    camp_conv = Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                                     custom_attributes: { 'campaign_id' => 777 }, created_at: now)
    plain_conv = Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                                      created_at: now)
    other_ch = Channel::WebWidget.create!(account: other_account, website_url: 'https://sales-other.example.test')
    other_inbox = Inbox.create!(account: other_account, name: 'Other Sales', channel: other_ch)
    other_contact = Contact.create!(account: other_account, name: 'Other Buyer')
    other_ci = ContactInbox.create!(contact: other_contact, inbox: other_inbox, source_id: SecureRandom.uuid)
    other_conv = Conversation.create!(account: other_account, inbox: other_inbox, contact: other_contact,
                                      contact_inbox: other_ci, custom_attributes: { 'campaign_id' => 999 }, created_at: now)

    order_inherited = Omni::SalesOrder.create!(account: account, conversation: camp_conv, inbox: inbox,
                                               external_order_id: 'ORD-S5-INH', source_platform: 'shopify',
                                               status: 'paid', currency: 'EGP', amount_cents: 5000, ordered_at: now)
    order_explicit = Omni::SalesOrder.create!(account: account, conversation: camp_conv, inbox: inbox,
                                              external_order_id: 'ORD-S5-EXP', source_platform: 'shopify',
                                              status: 'paid', currency: 'EGP', amount_cents: 6000,
                                              campaign_ref: 'explicit-ref', ordered_at: now)
    order_plain = Omni::SalesOrder.create!(account: account, conversation: plain_conv, inbox: inbox,
                                           external_order_id: 'ORD-S5-PLN', source_platform: 'shopify',
                                           status: 'paid', currency: 'EGP', amount_cents: 4000, ordered_at: now)
    Omni::ConversationInsight.create!(account: account, conversation: camp_conv, classification: 'confirmed_sale',
                                      lead_score: 80, sales_value_cents: 7000, currency: 'EGP', extracted_at: now)
    # Cross-tenant order referencing another account's conversation id cannot leak campaign_ref.
    cross_order = Omni::SalesOrder.create!(account: account, inbox: inbox, external_order_id: 'ORD-S5-X',
                                           source_platform: 'shopify', status: 'paid', currency: 'EGP',
                                           amount_cents: 1000, ordered_at: now)
    cross_order.update_columns(conversation_id: other_conv.id)

    refs = ActiveRecord::Base.connection.select_rows(
      "SELECT order_id, campaign_ref FROM analytics.sales_fact WHERE account_id = #{account.id}"
    ).to_h
    expect(refs[order_inherited.id]).to eq('777')
    expect(refs[order_explicit.id]).to eq('explicit-ref')
    expect(refs[order_plain.id]).to be_nil
    expect(refs[cross_order.id]).to be_nil

    range = { from: 1.day.ago.to_date.iso8601, to: Date.current.iso8601 }
    elapsed_ms = Benchmark.realtime do
      get '/api/omni/v1/reports/sales-insights', params: range, headers: admin_headers
    end * 1000.0

    expect(response).to have_http_status(:ok)
    expect(elapsed_ms).to be < 200.0
    rows = response.parsed_body['orders']
    expect(rows.find { |r| r['external_order_id'] == 'ORD-S5-INH' }['campaign_ref']).to eq('777')
    expect(rows.find { |r| r['external_order_id'] == 'ORD-S5-EXP' }['campaign_ref']).to eq('explicit-ref')
    expect(rows.find { |r| r['source'] == 'insight' }['campaign_ref']).to eq('777')
  end
end
