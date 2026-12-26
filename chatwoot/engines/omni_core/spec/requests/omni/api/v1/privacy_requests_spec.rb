# frozen_string_literal: true

require_relative '../../../../omni_privacy_helper'

RSpec.describe 'Omni API v1 — export and erase of personal data', type: :request do
  include_context 'with privacy requests'

  let!(:contact) { new_contact }
  let(:url) { '/api/omni/v1/privacy-requests' }

  def order(kind, headers: admin_h, **body)
    post url, params: { kind: kind, subject_type: 'contact', subject_id: contact.id, **body }, headers: headers, as: :json
    response.parsed_body
  end

  def last_audit
    Omni::AuditLog.where("action LIKE 'privacy.%'").order(:id).last
  end

  it 'is for Admins only, and only for the persons of their company' do
    %w[supervisor agent collaborator].each do |role|
      order('export', headers: member_headers("#{role}@demo.local", role))
      expect(response).to have_http_status(:forbidden)
    end
    foreign = new_contact(account: Account.create!(name: 'Second Demo'))
    foreign_user = member!('far@example.test', 'agent', account: foreign.account).user
    order('erase', subject_id: foreign.id, confirm_name: 'Mona Demo')
    expect(response).to have_http_status(:not_found)
    order('export', subject_type: 'user', subject_id: foreign_user.id)
    expect(response).to have_http_status(:not_found)
    put "/api/omni/v1/privacy-holds/#{foreign.id}", headers: admin_h
    expect(response).to have_http_status(:not_found)
    expect(Omni::PrivacyRequest.count).to eq(0)
  end

  it 'erases only when the name is typed, and says when a request is there already' do
    expect(order('erase', confirm_name: 'Mona')).to include('error' => 'name_mismatch')
    expect(order('erase')).to include('error' => 'name_mismatch')
    expect(contact.reload.name).to eq('Mona Demo')

    body = order('erase', confirm_name: ' Mona  Demo ', keep_text: true)
    expect(response).to have_http_status(:created)
    expect(body['request']).to include('kind' => 'erase', 'status' => 'pending', 'keep_text' => true, 'can_download' => false,
                                       'subject' => { 'type' => 'contact', 'id' => contact.id, 'name' => 'Mona Demo' })
    expect(last_audit).to have_attributes(action: 'privacy.erase_requested', actor_user_id: admin.id, target_id: contact.id.to_s)
    expect(last_audit.metadata).to eq('request_id' => body.dig('request', 'id'), 'keep_text' => true)

    expect(order('erase', confirm_name: 'Mona Demo')).to include('error' => 'already_open')
    expect(order('export')).to include('error' => 'erase_running')
  end

  it 'does the work in the background job, and lists the request with its state' do
    perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { order('erase', confirm_name: 'Mona Demo') }
    run_all(Omni::PrivacyRequest.last)

    get url, headers: admin_h
    row = response.parsed_body['requests'].sole
    expect(row).to include('status' => 'completed', 'services' => {}, 'requested_by' => 'Admin Demo')
    expect(row['subject']['name']).to eq("Former customer ##{contact.id}")
    expect(response.parsed_body).to include('page' => 1, 'has_more' => false)
    expect(order('erase', confirm_name: "Former customer ##{contact.id}")).to include('error' => 'already_erased')
  end

  it 'gives the file only to the Admin who asked, and writes down every download' do
    id = perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { order('export') }.dig('request', 'id')
    other_admin = member_headers('second.admin@example.test', 'admin')

    get "#{url}/#{id}/download", headers: other_admin
    expect(response).to have_http_status(:not_found)
    get url, headers: other_admin
    expect(response.parsed_body['requests'].sole['can_download']).to be(false)

    2.times { get "#{url}/#{id}/download", headers: admin_h }
    expect(response).to have_http_status(:ok)
    expect(response.headers).to include('Content-Type' => 'application/zip', 'Cache-Control' => 'no-store')
    expect(response.headers['Content-Disposition']).to include("personal-data-contact-#{contact.id}.zip")
    expect(response.body.b).to start_with("PK\x03\x04".b)
    expect(Omni::AuditLog.where(action: 'privacy.downloaded', actor_user_id: admin.id).count).to eq(2)

    travel_to(8.days.from_now) do
      later = person_headers('admin@demo.local', workspace_id: workspace.id, 'name' => 'Admin Demo')
      get "#{url}/#{id}/download", headers: later
      expect(response).to have_http_status(:not_found)
    end
  end

  it 'tries a failed request again, and only a failed one of the own company' do
    id = order('erase', confirm_name: 'Mona Demo').dig('request', 'id')
    post "#{url}/#{id}/retry", headers: admin_h
    expect(response.parsed_body['error']).to eq('not_failed')

    Omni::PrivacyRequest.find(id).update!(status: 'failed', failures: { 'omni-ai' => 'unreachable' }, next_attempt_at: nil)
    get url, headers: admin_h
    expect(response.parsed_body['requests'].sole).to include('status' => 'failed', 'services' => { 'omni-ai' => 'unreachable' })
    foreign_admin = member_headers('far@example.test', 'admin', account: Account.create!(name: 'Second Demo'))
    post "#{url}/#{id}/retry", headers: foreign_admin
    expect(response).to have_http_status(:not_found)

    expect { post "#{url}/#{id}/retry", headers: admin_h }.to have_enqueued_job(Omni::PrivacyRequestJob).with(id)
    expect(response.parsed_body['request']).to include('status' => 'pending', 'services' => {})
    expect(last_audit.action).to eq('privacy.retried')
  end

  describe 'a legal hold' do
    def hold(verb, record = contact)
      public_send(verb, "/api/omni/v1/privacy-holds/#{record.id}", headers: admin_h)
      response.parsed_body
    end

    it 'blocks the erase and the deletion, both on record, until it is lifted' do
      expect(hold(:put)['subject']).to include('held' => true)
      hold(:put)
      expect(order('erase', confirm_name: 'Mona Demo')).to include('error' => 'legal_hold')
      expect(last_audit).to have_attributes(action: 'privacy.refused', target_id: contact.id.to_s)
      expect(last_audit.metadata).to include('kind' => 'erase', 'reason' => 'legal_hold')
      delete "/api/omni/v1/contacts/#{contact.id}", headers: admin_h
      expect(response).to have_http_status(:unprocessable_entity)
      expect { contact.destroy! }.to raise_error(ActiveRecord::InvalidForeignKey)
      get "#{url}/holds", headers: admin_h
      expect(response.parsed_body['holds'].sole).to include('contact_id' => contact.id, 'name' => 'Mona Demo', 'placed_by' => 'Admin Demo')
      # An export is not an erase.
      order('export')
      expect(response).to have_http_status(:created)
      Omni::PrivacyRequest.delete_all

      expect(hold(:delete)['subject']).to include('held' => false)
      order('erase', confirm_name: 'Mona Demo')
      expect(response).to have_http_status(:created)
      expect(Omni::AuditLog.where("action LIKE 'privacy.hold%'").order(:id).pluck(:action))
        .to eq(%w[privacy.hold_placed privacy.hold_released])
    end

    it 'stops an erase that was ordered and has not started, and comes too late for one that has' do
      request = Omni::PrivacyRequest.find(order('erase', confirm_name: 'Mona Demo').dig('request', 'id'))
      hold(:put)

      expect(run_all(request)).to have_attributes(status: 'failed', failures: { 'omni-core' => 'legal_hold' })
      expect(contact.reload.name).to eq('Mona Demo')

      hold(:delete)
      service.try_again!(request)
      run_round(request)
      expect(hold(:put)).to include('error' => 'already_erased')
      expect(Omni::PrivacyHold.count).to eq(0)
    end

    it 'follows the contact into a merge, whichever of the two stays' do
      other = Contact.create!(account: workspace, name: 'Mona Second')
      hold(:put)

      Omni::ContactMerger.new(account: workspace, user: admin).merge!(keep_id: other.id, other_id: contact.id)

      expect(Omni::PrivacyHold.sole.contact_id).to eq(other.id)
      expect(order('erase', subject_id: contact.id, confirm_name: other.reload.name)).to include('error' => 'legal_hold')
    end
  end

  it 'keeps a held contact in the daily clean-up of contacts without a talk, and the clean-up goes on' do
    bare = Array.new(2) { Contact.create!(account: workspace, name: 'Visitor', created_at: 40.days.ago) }
    put "/api/omni/v1/privacy-holds/#{bare.first.id}", headers: admin_h

    Internal::RemoveStaleContactsService.new(account: workspace).perform

    expect(Contact.where(id: bare).ids).to eq([bare.first.id])
  end

  it 'lets nobody merge or delete a contact while a request for it is open' do
    other = Contact.create!(account: workspace, name: 'Mona Second')
    order('export')

    expect { Omni::ContactMerger.new(account: workspace, user: admin).merge!(keep_id: other.id, other_id: contact.id) }
      .to raise_error(Omni::ContactMerger::Error)
    delete "/api/omni/v1/contacts/#{contact.id}", headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it 'tells which contacts share the number, because what is kept by number then stays' do
    second = create(:channel_whatsapp, account: workspace, phone_number: '+15550100003', sync_templates: false,
                                       validate_provider_config: false)
    relative = Contact.create!(account: workspace, name: 'Same Phone Demo')
    ContactInbox.create!(contact: relative, inbox: second.inbox, source_id: phone.delete('+'))

    get "#{url}/subject", params: { subject_type: 'contact', subject_id: contact.id }, headers: admin_h

    expect(response.parsed_body['subject']).to include('name' => 'Mona Demo', 'erased' => false, 'held' => false, 'open_request' => nil,
                                                       'same_address' => [{ 'id' => relative.id, 'name' => 'Same Phone Demo' }])
  end

  it 'finds persons by name, number or address, and masks them when the switch is on' do
    colleague = member!('mona.colleague@example.test', 'agent', name: 'Mona Colleague').user
    find = lambda do |type, text|
      get "#{url}/subjects", params: { type: type, q: text }, headers: admin_h
      response.parsed_body['subjects']
    end
    expect(find.call('contact', '0100042').sole).to include('id' => contact.id, 'phone_number' => phone)
    expect(find.call('user', 'mona').sole).to include('id' => colleague.id, 'email' => 'mona.colleague@example.test')
    expect(find.call('contact', '')).to eq([])
    expect(find.call('company', 'mona')).to eq([])

    Omni::WorkspaceSetting.find_or_initialize_by(account_id: workspace.id).update!(mask_personal_data_enabled: true)
    contact.update!(name: phone)
    found = find.call('contact', '0100042').sole
    expect(found).to include('phone_number' => '••••42', 'email' => '••••', 'name' => '[number]')
    order('erase', confirm_name: '[number]')
    expect(response).to have_http_status(:created)
    get url, headers: admin_h
    expect(response.body).not_to include('5550100042')
  end

  %w[suspended closed].each do |state|
    it "exports and erases also while the company is #{state}" do
      Omni::CompanyStatus.new(account: workspace, actor: admin).change!('suspended')
      Omni::CompanyStatus.new(account: workspace.reload, actor: admin).change!('closed') if state == 'closed'
      get '/api/omni/v1/contacts', headers: admin_h
      expect(response).to have_http_status(:forbidden)

      id = perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { order('export') }.dig('request', 'id')
      get "#{url}/#{id}/download", headers: admin_h
      expect(response).to have_http_status(:ok)
      perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { order('erase', confirm_name: 'Mona Demo') }
      expect(contact.reload.name).to eq("Former customer ##{contact.id}")
      order('export', headers: member_headers('agent@demo.local', 'agent'))
      expect(response).to have_http_status(:forbidden)
    end
  end

  it 'filters the audit log by every privacy action at once' do
    order('export')
    Omni::AuditLog.record!(action: 'contact.created', account_id: workspace.id)

    get '/api/omni/v1/audit-logs', params: { action: 'privacy.*' }, headers: admin_h

    expect(response.parsed_body['audit_logs'].pluck('action')).to eq(['privacy.export_requested'])
  end

  describe 'after a backup was restored' do
    # What the backup holds again: the contact as it was, and no trace of the erase.
    def restore!(record, attributes)
      Omni::ErasedSubject.delete_all
      Omni::PrivacyRequest.delete_all
      Contact.where(id: record.id).delete_all
      Contact.insert(attributes.slice(*Contact.column_names))
    end

    it 'names the persons who are back, and erases them again on order, with the same choice' do
      before = contact.reload.attributes
      say(conversation_for(contact, status: :resolved), 'about the blue shirt')
      perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { order('erase', confirm_name: 'Mona Demo', keep_text: true) }
      entry = Omni::Privacy::ErasedList.entries.sole
      expect(entry.keys).to match_array(%w[account_id subject_type subject_id merged_ids erased_at request_id keep_text])
      restore!(contact, before)

      expect(Omni::Privacy::RepeatErases.new(run: false).call).to eq(["contact #{contact.id} (company #{workspace.id}): is back"])
      expect(contact.reload.name).to eq('Mona Demo')

      perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { Omni::Privacy::RepeatErases.new(run: true).call }
      expect(contact.reload.name).to eq("Former customer ##{contact.id}")
      expect(contact.conversations.sole.messages.incoming.pluck(:content)).to eq(['about the blue shirt'])
      expect(Omni::Privacy::RepeatErases.new(run: false).call).to eq([])
    end

    it 'also erases a contact again that was merged into the person after the backup' do
      old = Contact.create!(account: workspace, name: 'Mona Old', email: 'mona.old@example.test')
      before = [contact, old].map { |one| one.reload.attributes }
      Omni::ContactMerger.new(account: workspace, user: admin).merge!(keep_id: contact.id, other_id: old.id)
      perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { order('erase', confirm_name: 'Mona Demo') }
      expect(Omni::Privacy::ErasedList.entries.sole['merged_ids']).to eq([old.id])
      restore!(contact, before.first)
      Contact.insert(before.last.slice(*Contact.column_names))

      perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { Omni::Privacy::RepeatErases.new(run: true).call }

      expect(Contact.where(id: [contact.id, old.id]).order(:id).pluck(:name))
        .to eq([contact.id, old.id].sort.map { |id| "Former customer ##{id}" })
      expect(Omni::Privacy::RepeatErases.new(run: false).call).to eq([])
    end

    it 'never touches somebody who got the same id after the restore' do
      before = contact.reload.attributes
      perform_enqueued_jobs(only: Omni::PrivacyRequestJob) { order('erase', confirm_name: 'Mona Demo') }
      restore!(contact, before.merge('name' => 'New Person', 'created_at' => 1.hour.from_now))

      expect(Omni::Privacy::RepeatErases.new(run: true).call).to eq([])
      expect(contact.reload.name).to eq('New Person')
    end
  end
end
