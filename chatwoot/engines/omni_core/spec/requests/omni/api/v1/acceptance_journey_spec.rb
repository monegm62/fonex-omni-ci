# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'
require 'open3'
require 'puma'

# deploy/acceptance-journey.py against the real app, over a real port. Keycloak is played by one page and one token.
# What belongs to nginx, omni-flows and omni-ai is not here, so those lines fail: only omni-core's lines count.
RSpec.describe 'The acceptance check of a server', type: :request do
  let(:company) { Account.create!(name: 'Fonex Omni check') }
  let(:email) { 'acceptance-check@fonex.invalid' }

  before do
    user = Omni::UserProvisioner.find_or_create!(email: email, name: 'Acceptance Check')
    Omni::WorkspaceMembership.create!(account: company, user: user, role: 'admin')
    AccountUser.create!(account: company, user: user, role: 'administrator')
  end

  def keycloak(password)
    token = OmniJwtTestHelper.build_token('sub' => 'sub-check', 'email' => email, 'name' => 'Acceptance Check', 'omni_roles' => [])
    lambda do |env|
      request = Rack::Request.new(env)
      case request.path_info
      when %r{/protocol/openid-connect/auth} then [200, {}, ['<form id="kc" action="/auth/login?a=1&amp;b=2" method="post">']]
      when '/login'
        right = request.params.values_at('username', 'password', 'b') == [email, password, '2']
        right ? [302, { 'location' => "#{request.base_url}/app/auth/callback?code=c1" }, []] : [200, {}, ['Invalid password']]
      when %r{/token} then [200, {}, [{ access_token: token }.to_json]]
      else [404, {}, []]
      end
    end
  end

  def journey(password: 'right')
    app = Rack::URLMap.new('/auth' => keycloak('right'), '/' => Rails.application)
    server = Puma::Server.new(app, nil, min_threads: 1, max_threads: 2, log_writer: Puma::LogWriter.null)
    port = server.add_tcp_listener('127.0.0.1', 0).addr[1]
    server.run
    url = "http://127.0.0.1:#{port}"
    given = { url: url, issuer: "#{url}/auth/realms/x", company: company.id, email: email, password: password }
    out, = Open3.capture2e('python3', Rails.root.join('../deploy/acceptance-journey.py').to_s, stdin_data: given.to_json)
    out.lines(chomp: true)
  ensure
    server&.stop(true)
  end

  it 'goes through sign-in, web chat, a file, a ticket and a report, and finds them all right' do
    lines = journey
    expect(lines).to include('ok   sign-in', 'ok   web chat, a message in and an answer out', 'ok   live messages',
                             'ok   a file and its link: the link ends after 7 days', 'ok   a ticket', 'ok   a report'), lines.join("\n")
    expect(company.conversations.sole.messages.where(private: false).pluck(:content)).to include('Hello from the check', 'Hello back')
    expect(Omni::Ticket.where(account_id: company.id)).to be_empty
  end

  it 'stops at a sign-in that does not work, and never prints the password' do
    lines = journey(password: 'wrong-secret')
    expect(lines).to include(a_string_starting_with('FAIL sign-in: no way back to the app'), 'skip everything that needs a sign-in')
    expect(lines.join).not_to include('wrong-secret')
  end
end
