# frozen_string_literal: true

require_relative 'omni_owner_helper'

# A company with an Admin, a WhatsApp number and a web chat, and the two services beside omni-core.
RSpec.shared_context 'with privacy requests' do
  include_context 'with invitations'
  include ActiveJob::TestHelper

  # The person who is exported or erased, and what must be nowhere afterwards.
  let(:phone) { '+15550100042' }
  let(:email) { 'mona.demo@example.test' }
  let!(:admin_membership) { member!('admin@demo.local', 'admin', name: 'Admin Demo') }
  let(:admin) { admin_membership.user }
  let(:admin_h) { person_headers('admin@demo.local', workspace_id: workspace.id, 'name' => 'Admin Demo') }
  let!(:whatsapp) do
    create(:channel_whatsapp, account: workspace, provider: 'whatsapp_cloud', phone_number: '+15550100001',
                              sync_templates: false, validate_provider_config: false)
  end
  let(:service) { Omni::Privacy::Requests.new(account: workspace, actor: admin) }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: 'privacy-spec-secret', OMNI_AI_URL: 'http://omni-ai.test',
                      OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'privacy-spec-flows', OMNI_FLOWS_URL: 'http://omni-flows.test',
                      OMNI_ERASED_LIST_DIR: Dir.mktmpdir('erased-list')) { example.run }
  end

  before do
    @purged = Hash.new { |hash, service| hash[service] = [] }
    %w[omni-ai omni-flows].each do |name|
      stub_request(:post, %r{#{name}\.test/.+/privacy/purge}).to_return do |request|
        @purged[name] << JSON.parse(request.body)
        { status: 200, body: { done: true }.to_json }
      end
    end
    stub_request(:post, %r{privacy/export}).to_return(status: 200, body: { items: [], next: nil }.to_json)
    stub_request(:post, %r{/v1/runtime/(forget|sentiment)}).to_return(status: 204)
    stub_request(:any, /graph\.facebook\.com|gravatar\.com/).to_return(status: 200, body: '{}')
  end

  def person(type, record, account: workspace)
    Omni::Privacy::Subject.find!(account, type, record.id)
  end

  def erase!(type, record, keep_text: false, **)
    subject = person(type, record)
    request = service.create!(subject, kind: 'erase', keep_text: keep_text, confirm_name: subject.label, **)
    run_all(request)
  end

  # The pause before the next round is over.
  def due!(request)
    Omni::PrivacyRequest.open.where(id: request.id).update_all(next_attempt_at: 1.second.ago)
  end

  def run_round(request)
    due!(request)
    Omni::Privacy::Runner.new(request.id).call
  end

  # Every round, also the one five minutes later.
  def run_all(request)
    30.times { break if run_round(request).nil? || request.reload.status == 'waiting' }
    request.reload
  end

  def new_contact(account: workspace, **attrs)
    Contact.create!(account: account, name: 'Mona Demo', phone_number: phone, email: email, **attrs)
  end

  def conversation_for(contact, channel: whatsapp, **attrs)
    link = ContactInbox.find_by(contact: contact, inbox: channel.inbox) ||
           ContactInbox.create!(contact: contact, inbox: channel.inbox,
                                source_id: contact.phone_number.to_s.delete('+').presence || SecureRandom.uuid)
    create(:conversation, account: contact.account, inbox: channel.inbox, contact: contact, contact_inbox: link, **attrs)
  end

  def say(conversation, text, **attrs)
    given = { message_type: :incoming, sender: conversation.contact }.merge(attrs)
    create(:message, account: conversation.account, inbox: conversation.inbox, conversation: conversation, content: text, **given)
  end

  def file!(record, name, content: 'file of Mona')
    record.public_send(name).attach(io: StringIO.new(content), filename: "#{name}.txt", content_type: 'text/plain')
    record.save!
    record.public_send(name).blob
  end

  def on_disk?(blob)
    blob.service.exist?(blob.key)
  end

  # Every text of every table: nothing of the person may be left in the company. Returns "table.column".
  def places_with(*values, schemas: %w[public omni], except: [])
    connection = ActiveRecord::Base.connection
    columns = connection.select_rows(<<~SQL.squish)
      SELECT c.table_schema, c.table_name, c.column_name FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE t.table_type = 'BASE TABLE' AND c.table_schema IN (#{schemas.map { |s| connection.quote(s) }.join(',')})
        AND c.data_type IN ('text', 'character varying', 'json', 'jsonb', 'ARRAY')
    SQL
    columns.filter_map do |schema, table, column|
      next if except.include?("#{schema}.#{table}")

      name = connection.quote_column_name(column)
      match = values.map { |value| "#{name}::text ILIKE #{connection.quote("%#{value}%")}" }.join(' OR ')
      found = connection.select_value("SELECT 1 FROM #{schema}.#{connection.quote_table_name(table)} WHERE #{match} LIMIT 1")
      "#{schema}.#{table}.#{column}" if found
    end
  end
end
