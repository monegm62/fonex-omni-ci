# frozen_string_literal: true

require 'tempfile'
require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — FAQs (CSV/JSON Import) & Custom Fields Templates (🟡 5)', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme FAQ & CustomFields Ph5') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => "#{role.capitalize} Ph5",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def make_file_upload(content, filename:, content_type:)
    tf = Tempfile.new([File.basename(filename, '.*'), File.extname(filename)])
    tf.write(content)
    tf.rewind
    Rack::Test::UploadedFile.new(tf.path, content_type, false, original_filename: filename)
  end

  it 'manages FAQs with EN/AR tabs, RBAC, and synchronous 2,000-row CSV/JSON import (🟠 2, 🟠 4)' do
    _, agent_h = provision_user(role: 'agent', email: 'p5.faq.a@demo.local', sub: 'sub-p5-faq-a')
    _, sup_h = provision_user(role: 'supervisor', email: 'p5.faq.s@demo.local', sub: 'sub-p5-faq-s')

    # Agent cannot create/import FAQs
    post '/api/omni/v1/faqs', params: { language: 'en', title: 'Blocked', answer: 'No' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Supervisor creates EN + AR FAQs
    post '/api/omni/v1/faqs', params: { language: 'en', title: 'Warranty Policy', answer: '12 months standard warranty.' },
                              headers: sup_h, as: :json
    expect(response).to have_http_status(:created)
    en_id = response.parsed_body.dig('faq', 'id')

    post '/api/omni/v1/faqs', params: { language: 'ar', title: 'سياسة الضمان', answer: 'ضمان لمدة 12 شهراً.' },
                              headers: sup_h, as: :json
    expect(response).to have_http_status(:created)

    get '/api/omni/v1/faqs', params: { language: 'ar', q: 'الضمان' }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['faqs'].size).to eq(1)
    expect(response.parsed_body['counts_by_language']).to include('en' => 1, 'ar' => 1)

    # CSV export starts with the UTF-8 BOM so Excel shows the Arabic text
    get '/api/omni/v1/faqs/export', params: { language: 'ar', export_format: 'csv' }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.body.b).to start_with("\xEF\xBB\xBF".b)
    expect(response.body.dup.force_encoding('UTF-8')).to include('سياسة الضمان')

    patch "/api/omni/v1/faqs/#{en_id}", params: { answer: '24 months extended warranty.' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:ok)

    # Reject .xlsx on FAQ import (CSV & JSON only — 🟠 4)
    fake_xlsx = make_file_upload('PK', filename: 'faqs.xlsx', content_type: 'application/octet-stream')
    post '/api/omni/v1/faqs/import', params: { file: fake_xlsx }, headers: sup_h
    expect(response).to have_http_status(:unprocessable_entity)

    # JSON import with duplicate update
    json_body = JSON.generate([
                                { language: 'en', title: 'Warranty Policy', answer: 'Updated via JSON' },
                                { language: 'en', title: 'Shipping Speed', answer: '2 business days' }
                              ])
    post '/api/omni/v1/faqs/import',
         params: { file: make_file_upload(json_body, filename: 'faqs.json', content_type: 'application/json'),
                   on_duplicate: 'update' },
         headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to include('imported_count' => 1, 'updated_count' => 1)

    # 2,000-row CSV synchronous FAQ import timing measurement (🟠 2)
    csv_lines = ['language,title,answer,category']
    2_000.times { |i| csv_lines << "en,FAQ Question #{i},Answer body for item #{i},General" }
    csv_upload = make_file_upload("#{csv_lines.join("\n")}\n", filename: 'bulk-faqs.csv', content_type: 'text/csv')
    post '/api/omni/v1/faqs/import', params: { file: csv_upload }, headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['imported_count']).to eq(2_000)
    duration_ms = response.parsed_body['duration_ms']
    puts "[OMNI_PHASE5_FAQ_IMPORT_2000_MS] #{duration_ms}"
    expect(duration_ms).to be < 15_000

    delete "/api/omni/v1/faqs/#{en_id}", headers: sup_h
    expect(response).to have_http_status(:no_content)
  end

  it 'enforces Custom Field Template RBAC, key uniqueness, Chatwoot/prechat conflicts, and update-only required rules (🟡 5)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p5.cf.a@demo.local', sub: 'sub-p5-cf-a')
    _, sup_h = provision_user(role: 'supervisor', email: 'p5.cf.s@demo.local', sub: 'sub-p5-cf-s')
    _, admin_h = provision_user(role: 'admin', email: 'p5.cf.adm@demo.local', sub: 'sub-p5-cf-adm')

    # Pre-existing contact created BEFORE custom field templates exist (with Chatwoot/widget unknown keys)
    ch = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'CF Web', tag: 'cf_web_ph5' }
    )
    ch.inbox.channel.update!(
      pre_chat_form_options: { 'pre_chat_fields' => [{ 'name' => 'order_ref_prechat', 'type' => 'text' }] }
    )
    CustomAttributeDefinition.create!(
      account: workspace, attribute_display_name: 'Legacy CRM Code',
      attribute_key: 'legacy_crm_code', attribute_model: :contact_attribute, attribute_display_type: :text
    )
    InboxMember.create!(inbox: ch.inbox, user: agent)

    old_contact = Contact.create!(
      account: workspace, name: 'Legacy Customer', email: 'legacy@example.test',
      custom_attributes: { 'widget_utm' => 'promo-1', 'legacy_crm_code' => 'CRM-9' }
    )
    ci = ContactInbox.create!(contact: old_contact, inbox: ch.inbox, source_id: 'cf-src-1')
    conv = Conversation.create!(account: workspace, inbox: ch.inbox, contact: old_contact, contact_inbox: ci, assignee: agent)

    # RBAC: supervisor and agent get 403 on write
    tpl_payload = {
      name: 'Customer Tier Info', entity_type: 'contact', active: true,
      fields: [
        { field_key: 'account_tier', label: 'Account Tier', field_type: 'select', options: %w[bronze silver gold], required: true },
        { field_key: 'portal_url', label: 'Portal URL', field_type: 'url', required: false }
      ]
    }
    post '/api/omni/v1/custom-field-templates', params: tpl_payload, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)
    post '/api/omni/v1/custom-field-templates', params: tpl_payload, headers: agent_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Admin creates template
    post '/api/omni/v1/custom-field-templates', params: tpl_payload, headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    tpl_id = response.parsed_body.dig('template', 'id')

    # Duplicate field_key across a SECOND template for same entity_type is rejected (🟡 5)
    post '/api/omni/v1/custom-field-templates',
         params: { name: 'Second Contact Template', entity_type: 'contact',
                   fields: [{ field_key: 'account_tier', label: 'Dup Tier', field_type: 'text' }] },
         headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Chatwoot CustomAttributeDefinition conflict rejected (🟡 5)
    post '/api/omni/v1/custom-field-templates',
         params: { name: 'Conflict CW', entity_type: 'contact',
                   fields: [{ field_key: 'legacy_crm_code', label: 'CW Dup', field_type: 'text' }] },
         headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Webchat pre-chat field conflict rejected (🟡 5)
    post '/api/omni/v1/custom-field-templates',
         params: { name: 'Conflict Prechat', entity_type: 'contact',
                   fields: [{ field_key: 'order_ref_prechat', label: 'Prechat Dup', field_type: 'text' }] },
         headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Creating a new contact without required `account_tier` fails (422)
    post '/api/omni/v1/contacts', params: { name: 'Missing Req', email: 'missing@example.test' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Creating with invalid javascript: URL fails (422)
    post '/api/omni/v1/contacts',
         params: { name: 'Bad URL', email: 'badurl@example.test',
                   custom_attributes: { account_tier: 'gold', portal_url: 'javascript:alert(1)' } },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Creating with valid custom fields succeeds
    post '/api/omni/v1/contacts',
         params: { name: 'Valid Gold', email: 'gold@example.test',
                   custom_attributes: { account_tier: 'gold', portal_url: 'https://portal.example.test' } },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    gold_contact = Contact.find(response.parsed_body.dig('contact', 'id'))

    # EXACT 🟡 5 CASE: Renaming an old contact from Customer 360 succeeds WITHOUT failing on newly added required field,
    # and preserves unknown Chatwoot/widget keys (`widget_utm`, `legacy_crm_code`)!
    patch "/api/omni/v1/inbox/conversations/#{conv.id}/contact",
          params: { name: 'Legacy Customer Renamed' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    old_contact.reload
    expect(old_contact.name).to eq('Legacy Customer Renamed')
    expect(old_contact.custom_attributes).to include('widget_utm' => 'promo-1', 'legacy_crm_code' => 'CRM-9')

    # Explicitly submitting blank for required key on update DOES fail (422)
    patch "/api/omni/v1/contacts/#{gold_contact.id}",
          params: { custom_attributes: { account_tier: '' } }, headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Deactivating or deleting template keeps stored JSONB values (hidden, not wiped — 🟡 5)
    patch "/api/omni/v1/custom-field-templates/#{tpl_id}", params: { active: false }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(gold_contact.reload.custom_attributes['account_tier']).to eq('gold')

    delete "/api/omni/v1/custom-field-templates/#{tpl_id}", headers: admin_h
    expect(response).to have_http_status(:no_content)
    expect(gold_contact.reload.custom_attributes['account_tier']).to eq('gold')
  end

  it 'passes unchanged stored custom field values through on update after template schema changes (review 🟠 1)' do
    admin, admin_h = provision_user(role: 'admin', email: 'p5.cf1.adm@demo.local', sub: 'sub-p5-cf1-adm')
    agent, agent_h = provision_user(role: 'agent', email: 'p5.cf1.ag@demo.local', sub: 'sub-p5-cf1-ag')
    ch = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'CF Review Web', tag: 'cf_rev_web_ph5' }
    )
    InboxMember.create!(inbox: ch.inbox, user: agent)
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'CF Review WG', priority: 1, member_ids: [admin.id, agent.id] }, actor: admin
    )

    # Create Contact & Ticket templates with select + text fields
    post '/api/omni/v1/custom-field-templates',
         params: {
           name: 'Contact Evolving', entity_type: 'contact',
           fields: [
             { field_key: 'loyalty_tier', label: 'Loyalty Tier', field_type: 'select', options: %w[gold silver], required: true },
             { field_key: 'legacy_code', label: 'Legacy Code', field_type: 'text', required: false },
             { field_key: 'notes_label', label: 'Notes Label', field_type: 'text', required: false }
           ]
         },
         headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    contact_tpl_id = response.parsed_body.dig('template', 'id')

    post '/api/omni/v1/custom-field-templates',
         params: {
           name: 'Ticket Evolving', entity_type: 'ticket',
           fields: [
             { field_key: 'tkt_tier', label: 'Ticket Tier', field_type: 'select', options: %w[gold silver], required: true },
             { field_key: 'tkt_code', label: 'Ticket Code', field_type: 'text', required: false }
           ]
         },
         headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    ticket_tpl_id = response.parsed_body.dig('template', 'id')

    # Create a contact & a ticket holding the original values
    post '/api/omni/v1/contacts',
         params: {
           name: 'Sara Original', email: 'sara.orig@example.test',
           custom_attributes: { loyalty_tier: 'gold', legacy_code: 'abc-legacy', notes_label: 'v1' }
         },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    contact = Contact.find(response.parsed_body.dig('contact', 'id'))
    ci = ContactInbox.create!(contact: contact, inbox: ch.inbox, source_id: 'cf-rev-src-1')
    conv = Conversation.create!(account: workspace, inbox: ch.inbox, contact: contact, contact_inbox: ci, assignee: agent)

    post '/api/omni/v1/tickets',
         params: {
           subject: 'Original Ticket', workgroup_id: wg.id,
           custom_attributes: { tkt_tier: 'gold', tkt_code: 'tkt-legacy' }
         },
         headers: agent_h, as: :json
    expect(response).to have_http_status(:created)
    ticket_id = response.parsed_body.dig('ticket', 'id')

    # Admin removes 'gold' option from select AND changes text -> number on both templates
    patch "/api/omni/v1/custom-field-templates/#{contact_tpl_id}",
          params: {
            fields: [
              { field_key: 'loyalty_tier', label: 'Loyalty Tier', field_type: 'select', options: %w[silver], required: true },
              { field_key: 'legacy_code', label: 'Legacy Code', field_type: 'number', required: false },
              { field_key: 'notes_label', label: 'Notes Label', field_type: 'text', required: false }
            ]
          },
          headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)

    patch "/api/omni/v1/custom-field-templates/#{ticket_tpl_id}",
          params: {
            fields: [
              { field_key: 'tkt_tier', label: 'Ticket Tier', field_type: 'select', options: %w[silver], required: true },
              { field_key: 'tkt_code', label: 'Ticket Code', field_type: 'number', required: false }
            ]
          },
          headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)

    # (a) Contact form sends whole custom_attributes object while editing only name -> 200 & old values preserved
    patch "/api/omni/v1/contacts/#{contact.id}",
          params: {
            name: 'Sara Renamed',
            custom_attributes: { loyalty_tier: 'gold', legacy_code: 'abc-legacy', notes_label: 'v1' }
          },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(contact.reload.name).to eq('Sara Renamed')
    expect(contact.custom_attributes).to include('loyalty_tier' => 'gold', 'legacy_code' => 'abc-legacy')

    # (b) Customer 360 edits another custom field while sending full custom_attributes -> 200 & old values preserved
    patch "/api/omni/v1/inbox/conversations/#{conv.id}/contact",
          params: {
            name: 'Sara Renamed',
            custom_attributes: { loyalty_tier: 'gold', legacy_code: 'abc-legacy', notes_label: 'v2' }
          },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(contact.reload.custom_attributes).to include('loyalty_tier' => 'gold', 'legacy_code' => 'abc-legacy', 'notes_label' => 'v2')

    # (c) Submitting a NEW invalid value for the changed select or number field -> 422
    patch "/api/omni/v1/contacts/#{contact.id}",
          params: { custom_attributes: { loyalty_tier: 'bronze', legacy_code: 'abc-legacy', notes_label: 'v2' } },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    patch "/api/omni/v1/contacts/#{contact.id}",
          params: { custom_attributes: { loyalty_tier: 'gold', legacy_code: 'still-bad-num', notes_label: 'v2' } },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Same for Ticket: (a) edit subject sending full custom_attributes -> 200 & old values preserved
    patch "/api/omni/v1/tickets/#{ticket_id}",
          params: {
            subject: 'Updated Subject Only',
            custom_attributes: { tkt_tier: 'gold', tkt_code: 'tkt-legacy' }
          },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    ticket = Omni::Ticket.find(ticket_id)
    expect(ticket.subject).to eq('Updated Subject Only')
    expect(ticket.custom_attributes).to include('tkt_tier' => 'gold', 'tkt_code' => 'tkt-legacy')

    # Same for Ticket: (c) submitting a NEW invalid value -> 422
    patch "/api/omni/v1/tickets/#{ticket_id}",
          params: { custom_attributes: { tkt_tier: 'bronze', tkt_code: 'tkt-legacy' } },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    patch "/api/omni/v1/tickets/#{ticket_id}",
          params: { custom_attributes: { tkt_tier: 'gold', tkt_code: 'still-not-num' } },
          headers: agent_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
  end
end
