# frozen_string_literal: true

require_relative 'omni_invitation_helper'

# The installation owner: signed in, the owner of the installation row, a member of nothing.
RSpec.shared_context 'with an installation owner' do
  include_context 'with invitations'

  let!(:owner) { create(:user, email: 'owner@demo.local', name: 'Owner Demo') }
  let(:owner_headers) { person_headers('owner@demo.local', 'name' => 'Owner Demo') }
  let(:installation_url) { '/api/omni/v1/installation/workspaces' }

  before { Omni::Installation.current.update!(owner_user_id: owner.id) }

  def update_company(account, body)
    patch "#{installation_url}/#{account.id}", params: body, headers: owner_headers, as: :json
    response.parsed_body
  end
end
