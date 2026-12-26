# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# wa-2: the person who reads "no more offers" can act on it.
RSpec.describe 'Omni API v1 — stopping marketing messages for one contact', type: :request do
  let!(:workspace) { Account.create!(name: 'Marketing stop') }
  let!(:other) { Account.create!(name: 'Another company') }
  let(:inbox) do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    config = { 'api_key' => 'tok', 'phone_number_id' => 'pn-cm', 'business_account_id' => 'waba-cm', 'app_secret' => 'sec' }
    channel = Channel::Whatsapp.create!(account: workspace, phone_number: '+201200006401', provider: 'whatsapp_cloud',
                                        provider_config: config)
    Inbox.create!(account: workspace, name: 'WA', channel: channel)
  end
  # The contact's phone differs from the WhatsApp number the customer writes from.
  let(:contact) do
    Contact.create!(account: workspace, name: 'Mona', phone_number: '+201200006499').tap do |person|
      ContactInbox.create!(contact: person, inbox: inbox, source_id: '201200006402')
    end
  end
  let(:hmacs) { %w[+201200006499 +201200006402].map { |phone| Omni::PhoneHmac.for_phone(phone) } }

  def headers_for(role, account: workspace)
    email = "cm.#{role}@demo.local"
    user = User.find_by(email: email) || User.create!(name: role, email: email, password: 'Password123!')
    Omni::OidcIdentity.find_or_create_by!(issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: "sub-#{email}") do |id|
      id.assign_attributes(user: user, omni_role: role, last_synced_at: Time.current)
    end
    AccountUser.find_or_create_by!(account: account, user: user) { |row| row.role = role == 'admin' ? :administrator : :agent }
    Omni::WorkspaceMembership.find_or_create_by!(account: account, user: user) { |row| row.role = role }
    token = OmniJwtTestHelper.build_token('sub' => "sub-#{email}", 'email' => email, 'name' => role, 'omni_roles' => ["omni_#{role}"])
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => account.id.to_s }
  end

  def change(role, opted_out, account: workspace)
    put "/api/omni/v1/contacts/#{contact.id}/marketing",
        params: { opted_out: opted_out }, headers: headers_for(role, account: account), as: :json
    response
  end

  def state = get("/api/omni/v1/contacts/#{contact.id}/marketing", headers: headers_for('agent')) && response.parsed_body

  it 'lets an agent stop marketing for every number of the contact' do
    consent = Omni::MarketingConsent.create!(account: workspace, phone_hmac: hmacs.last, source: 'form', given_at: 1.day.ago)
    Omni::CampaignOptOut.create!(account: workspace, phone_hmac: hmacs.first, source: 'user_preferences')
    expect(state).to eq('available' => true, 'opted_out' => true)
    Omni::CampaignOptOut.delete_all
    expect(state).to eq('available' => true, 'opted_out' => false)

    2.times { expect(change('agent', true)).to have_http_status(:ok) }

    expect(state).to eq('available' => true, 'opted_out' => true)
    expect(Omni::CampaignOptOut.for_account(workspace.id).pluck(:phone_hmac, :source)).to match_array(hmacs.map { |hmac| [hmac, 'manual'] })
    expect(consent.reload.withdrawn_at).to be_present
    audit = Omni::AuditLog.where(account_id: workspace.id, action: 'campaign.opt_out_updated').last
    expect(audit).to have_attributes(target_type: 'Contact', target_id: contact.id.to_s)
    expect(audit.metadata.to_json).not_to include('2012000064')
  end

  it 'lets only an Admin allow marketing again' do
    change('agent', true)

    expect(change('supervisor', false)).to have_http_status(:forbidden)
    expect(state['opted_out']).to be(true)
    expect(change('admin', false)).to have_http_status(:ok)
    expect(state['opted_out']).to be(false)
  end

  it 'refuses a Collaborator, another company and an answer that is not yes or no' do
    expect(change('collaborator', true).status).to be_in([403, 404])
    expect(change('agent', 'maybe')).to have_http_status(:unprocessable_entity)
    expect(change('agent', true, account: other)).to have_http_status(:not_found)
    expect(Omni::CampaignOptOut.count).to eq(0)
  end

  it 'has nothing to stop for a contact without a number' do
    contact.contact_inboxes.destroy_all
    contact.update_columns(phone_number: nil)

    expect(state).to eq('available' => false, 'opted_out' => false)
    expect(change('agent', true)).to have_http_status(:unprocessable_entity)
  end
end
