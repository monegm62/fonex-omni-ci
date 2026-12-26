# frozen_string_literal: true

require_relative 'omni_spec_helper'

# A server set up for inviting, with a stubbed Keycloak. Link mode unless SMTP_ADDRESS is set (:smtp).
RSpec.shared_context 'with invitations' do
  let(:keycloak_users_url) { 'http://keycloak.test/auth/admin/realms/fonex-omni/users' }
  let!(:workspace) { Account.create!(name: 'Acme Invite Demo') }
  let(:admin_headers) { member_headers('inviter@demo.local', 'admin', name: 'Inviter Demo') }

  around do |example|
    names = %w[OMNI_KEYCLOAK_ADMIN_URL OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET FRONTEND_URL SMTP_ADDRESS OMNI_OIDC_JIT_PROVISION
               OMNI_DEFAULT_WORKSPACE_ID OMNI_RATE_LIMIT_INVITATIONS]
    before = names.index_with { |name| ENV.fetch(name, nil) }
    ENV.update('OMNI_KEYCLOAK_ADMIN_URL' => 'http://keycloak.test/auth', 'OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET' => 'kc-client-secret-demo',
               'FRONTEND_URL' => 'https://omni.demo.test', 'SMTP_ADDRESS' => example.metadata[:smtp] ? 'smtp.demo.test' : nil,
               'OMNI_OIDC_JIT_PROVISION' => 'false', 'OMNI_DEFAULT_WORKSPACE_ID' => nil)
    ActionMailer::Base.deliveries.clear
    # Without SMTP_ADDRESS at boot the app sends through sendmail, also in tests.
    before_method = Omni::InvitationMailer.delivery_method
    Omni::InvitationMailer.delivery_method = :test
    example.run
  ensure
    ENV.update(before)
    Omni::InvitationMailer.delivery_method = before_method
  end

  # A copy link is refused once there are two companies; links made before stay, and these check them.
  before do |example|
    allow(Omni::InvitationActions).to receive(:copy_link_refused?).and_return(false) if example.metadata[:links_for_many]
  end

  before do
    stub_request(:post, 'http://keycloak.test/auth/realms/fonex-omni/protocol/openid-connect/token')
      .to_return(status: 200, body: { access_token: 'kc-service-token' }.to_json)
  end

  # The token of someone signed in at Keycloak. Invited people have no omni_* role there.
  def person_headers(email, sub: "sub-#{email}", workspace_id: nil, **claims)
    token = OmniJwtTestHelper.build_token({ 'sub' => sub, 'email' => email, 'name' => 'Person Demo', 'omni_roles' => [] }
                                            .merge(claims.stringify_keys))
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace_id&.to_s }.compact
  end

  def member!(email, role, account: workspace, name: 'Member Demo')
    user = User.find_by(email: email) || create(:user, email: email, name: name, display_name: name)
    AccountUser.create!(account: account, user: user, role: role == 'admin' ? :administrator : :agent)
    Omni::WorkspaceMembership.create!(account: account, user: user, role: role)
  end

  def member_headers(email, role, account: workspace, name: 'Member Demo')
    member!(email, role, account: account, name: name)
    person_headers(email, workspace_id: account.id, 'name' => name)
  end

  def invite(email, role: 'agent', name: 'Invited Demo', headers: admin_headers)
    post '/api/omni/v1/invitations', params: { name: name, email: email, role: role }, headers: headers, as: :json
    response.parsed_body
  end

  # The raw token out of the link the Admin gets when the server has no SMTP.
  def invite_token(email, **)
    invite(email, **).fetch('link').split('#').last
  end

  def invitation_for(email, account: workspace)
    Omni::Invitation.where(account_id: account.id, email: email).order(:id).last!
  end

  def stub_keycloak_account(email, verified: true, id: "kc-#{email}")
    stub_request(:get, keycloak_users_url).with(query: { email: email, exact: true })
                                          .to_return(status: 200, body: [{ id: id, email: email, emailVerified: verified }].to_json)
  end

  def stub_no_keycloak_account(email)
    stub_request(:get, keycloak_users_url).with(query: { email: email, exact: true }).to_return(status: 200, body: '[]')
  end

  def stub_keycloak_create(email, id: "kc-#{email}")
    stub_no_keycloak_account(email)
    stub_request(:post, keycloak_users_url).to_return(status: 201, headers: { 'Location' => "#{keycloak_users_url}/#{id}" })
  end

  # What the request log would hold at debug level.
  def logged
    io = StringIO.new
    logger = ActiveSupport::Logger.new(io, level: Logger::DEBUG)
    old = [ActionController::Base, ActionMailer::Base, ActiveRecord::Base].index_with(&:logger)
    allow(Rails).to receive(:logger).and_return(logger)
    old.each_key { |base| base.logger = logger }
    yield
    io.string
  ensure
    old&.each { |base, previous| base.logger = previous }
    allow(Rails).to receive(:logger).and_call_original
  end
end
