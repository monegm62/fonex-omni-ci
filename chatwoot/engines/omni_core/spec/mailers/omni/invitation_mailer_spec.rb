# frozen_string_literal: true

require_relative '../../omni_invitation_helper'

RSpec.describe Omni::InvitationMailer do
  include_context 'with invitations'

  let(:link) { 'https://omni.demo.test/app/invitation#raw-token' }
  let(:inviter) { create(:user, name: 'Inviter <b>Demo</b>', display_name: 'Inviter <b>Demo</b>', email: 'mail.inviter@demo.local') }
  let(:invitation) do
    Omni::Invitation.new(account: workspace, email: 'guest@demo.local', full_name: 'Guest Demo', role: 'agent').tap do |record|
      record.issue_token(inviter: inviter, delivery: 'email')
      record.save!
    end
  end
  let(:mail) { described_class.with(invitation: invitation, link: link).invite }

  it 'names the inviter, the workspace and the product, and escapes what people typed' do
    Omni::WorkspaceSetting.create!(account: workspace, branding: { 'product_name' => 'Demo Desk' })

    expect(mail.subject).to eq('Inviter <b>Demo</b> has invited you to join Acme Invite Demo')
    html = mail.body.encoded
    expect(html).to include('Inviter &lt;b&gt;Demo&lt;/b&gt; invited you to join the Acme Invite Demo workspace on Demo Desk.')
    expect(html).to include(%(href="#{link}"), 'Accept Invitation', 'Invitation link will expire within 24 hours')
    expect(html).not_to include('Chatwoot', '<b>')
  end

  it 'shows the workspace and the role, in the product colours' do
    html = mail.body.decoded

    expect(html).to include('>Acme Invite Demo</span>', '>Agent</span>', '>A</td>')
    expect(html).to include('background-color: #1B2559', 'color: #FFFFFF;">Accept Invitation')
    expect(html).not_to match(/\{\{|\{%/)
  end

  it 'takes the colour of the workspace and keeps the button readable on a light one' do
    Omni::WorkspaceSetting.create!(account: workspace, branding: { 'primary_color' => '#F2C94C' })

    expect(mail.body.decoded).to include('fillcolor="#F2C94C"', 'color: #131B45;">Accept Invitation')
  end

  it 'is Arabic, right to left, for a workspace that works in Arabic' do
    Omni::WorkspaceSetting.create!(account: workspace, default_locale: 'ar')

    expect(mail.subject).to eq('Inviter <b>Demo</b> دعاك للانضمام إلى Acme Invite Demo')
    html = mail.body.decoded.force_encoding('UTF-8')
    expect(html).to include('dir="rtl"', 'قبول الدعوة', 'وكيل خدمة', link)
  end
end
