# frozen_string_literal: true

require_relative 'omni_owner_helper'

# Licences signed with a key made for this run only.
RSpec.shared_context 'with a licence key' do
  include ActiveSupport::Testing::TimeHelpers

  let(:licence_key) { OpenSSL::PKey.generate_key('ED25519') }
  let(:keys_dir) { Pathname.new(Dir.mktmpdir) }
  let(:installation) { Omni::Installation.current }

  before do
    keys_dir.join('spec-1.pub').write(licence_key.public_to_pem)
    stub_const('Omni::LicenceFile::KEYS_DIR', keys_dir)
  end

  after { FileUtils.remove_entry(keys_dir) }

  def licence_text(key: licence_key, name: 'spec-1', **change)
    payload = { installation_id: installation.id, customer: 'Demo Customer', plan_name: 'Standard', companies: nil, users: nil,
                channels: nil, ends_on: 60.days.from_now.to_date.iso8601, grace_days: 14, issued_at: Time.current.iso8601 }.merge(change)
    data = "FXL1.#{name}.#{Base64.urlsafe_encode64(payload.to_json, padding: false)}"
    "#{data}.#{Base64.urlsafe_encode64(key.sign(nil, data), padding: false)}"
  end

  def licence!(**)
    Omni::InstallationLicence.upload!(licence_text(**), actor: nil)
  end

  # The daily check, on each of these days from now.
  def check_daily(days)
    days.each { |day| travel_to(day.days.from_now) { Omni::InstallationLicence.check! } }
  end

  def state = Omni::InstallationLicence.fresh.state
end
