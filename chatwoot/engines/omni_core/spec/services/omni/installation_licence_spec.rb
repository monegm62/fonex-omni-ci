# frozen_string_literal: true

require_relative '../../omni_licence_helper'

RSpec.describe Omni::InstallationLicence do
  include_context 'with an installation owner'
  include_context 'with a licence key'

  def audits(action) = Omni::AuditLog.where(action: "installation.#{action}").order(:id)

  def problem_of(text)
    described_class.upload!(text, actor: owner)
    nil
  rescue Omni::LicenceFile::Invalid => e
    e.code
  end

  describe 'the file' do
    it 'reads what the issuing tool writes' do
      folder = Omni::Engine.root.join('spec/fixtures/licence')
      stub_const('Omni::LicenceFile::KEYS_DIR', folder)
      file = Omni::LicenceFile.read(folder.join('fixture.lic').read, '0f0e0d0c-0b0a-4908-8706-050403020100')
      expect(file).to have_attributes(customer: 'عميل تجريبي', plan_name: 'Standard', ends_on: Date.new(2099, 12, 31), grace_days: 14,
                                      limits: { 'companies' => 3, 'users' => 25, 'channels' => nil })
    end

    it 'ships no private key' do
      expect(Omni::Engine.root.join('config/licence_keys').glob('**/*').select(&:file?).map(&:read).join).not_to include('PRIVATE KEY')
    end

    it 'is refused when it is changed, signed by another key, for another installation, ended or not a licence' do
      good = licence_text
      head, name, payload, signature = good.split('.')
      more = Base64.urlsafe_encode64(JSON.parse(Base64.urlsafe_decode64(payload)).merge('users' => 999).to_json, padding: false)
      {
        [head, name, more, signature].join('.') => 'invalid',
        [head, name, payload].join('.') => 'invalid',
        "#{good}.x" => 'invalid',
        good.sub('spec-1', 'spec-2') => 'invalid',
        good.sub('spec-1', '../spec-1') => 'invalid',
        licence_text(key: OpenSSL::PKey.generate_key('ED25519')) => 'invalid',
        licence_text(users: 'many') => 'invalid',
        licence_text(ends_on: 'soon') => 'invalid',
        licence_text(customer: nil) => 'invalid',
        ('x' * 10_000) => 'invalid',
        licence_text(installation_id: SecureRandom.uuid) => 'other_installation',
        licence_text(ends_on: 2.days.ago.to_date.iso8601) => 'ended',
        ' ' => 'missing'
      }.each { |text, code| expect(problem_of(text)).to eq(code), text.first(60) }

      expect(state).to eq('none')
      expect(audits('licence_refused').count).to eq(13)
      expect(audits('licence_refused').last).to have_attributes(actor_user_id: owner.id, metadata: { 'reason' => 'missing' })
    end

    it 'is taken with the line breaks a mail program adds' do
      expect(problem_of(licence_text.scan(/.{1,60}/).join("\r\n"))).to be_nil
    end

    it 'is not valid while its key cannot be read' do
      text = licence_text
      allow_any_instance_of(Pathname).to receive(:read).and_raise(Errno::EACCES)
      expect(problem_of(text)).to eq('invalid')
    end

    it 'is refused when it was issued before the present one; the present one may come again' do
      old = travel_to(3.days.ago) { licence_text(users: 500) }
      present = licence_text(users: 5)
      expect([problem_of(present), problem_of(present)]).to eq([nil, nil])
      expect(problem_of(old)).to eq('older')
      expect(described_class.fresh.limits).to include('users' => 5)
    end

    it 'keeps the licence before it when a new one is refused' do
      licence!(users: 5)
      problem_of('nonsense')
      expect(described_class.fresh).to have_attributes(state: 'active', limits: include('users' => 5))
    end
  end

  describe 'its state' do
    it 'refuses nothing while there never was one' do
      described_class.check!
      expect(state).to eq('none')
      expect(%i[companies users channels campaigns].map { |kind| described_class.refusal(kind) }).to all(be_nil)
      expect(installation.reload).to have_attributes(licence_state: nil, licence_seen_at: nil)
    end

    it 'goes from active to ended by the date, refuses additions only after the grace time, and notes each step' do
      licence!(ends_on: 60.days.from_now.to_date.iso8601)
      { 1..40 => 'active', 41..50 => 'ending', 51..61 => 'grace', 62..73 => 'grace', 74..76 => 'ended' }.each do |days, expected|
        check_daily(days)
        travel_to(days.last.days.from_now) do
          expect(state).to eq(expected), "days #{days}"
          refused = expected == 'ended' ? :licence_ended : nil
          expect(%i[companies users channels campaigns].map { |kind| described_class.refusal(kind) }).to all(eq(refused))
        end
      end
      expect(audits('licence_state_changed').pluck(:metadata))
        .to eq([%w[active ending], %w[ending grace], %w[grace ended]].map { |from, to| { 'from' => from, 'to' => to } })
    end

    it 'gives a licence that stopped being readable the grace time too, and recovers when it is back' do
      licence!(users: 1, channels: 5)
      member!('one@demo.local', 'agent')
      keys_dir.join('spec-1.pub').rename(keys_dir.join('gone.pub'))
      described_class.check!
      expect(described_class.fresh).to have_attributes(state: 'grace', problem: 'invalid')
      # The limits it had still hold meanwhile.
      expect(described_class.refusal(:users)).to eq(:licence_seats_full)
      expect(described_class.refusal(:channels)).to be_nil

      check_daily(1..15)
      travel_to(15.days.from_now) do
        expect(described_class.refusal(:users)).to eq(:licence_ended)
        keys_dir.join('gone.pub').rename(keys_dir.join('spec-1.pub'))
        described_class.check!
        expect(state).to eq('active')
        expect(installation.reload.licence_failing_since).to be_nil
      end
    end

    it 'does not come back when the clock is set back, and a later licence ends a clock that ran ahead' do
      old = licence_text(ends_on: 5.days.from_now.to_date.iso8601)
      described_class.upload!(old, actor: owner)
      check_daily(1..30)

      expect(state).to eq('ended')
      expect(described_class.fresh.details(installation.reload)).to include(clock_back: true)
      expect(problem_of(old)).to eq('ended')

      travel_to(1.hour.from_now) { licence! }
      expect(described_class.fresh.details(installation.reload)).to include(state: 'active', clock_back: false)
    end

    it 'only suspects a clock that jumps ahead, until a check on a later day agrees' do
      licence!
      # Two starts of one evening do not agree with each other.
      travel_to(300.days.from_now.midday) { described_class.check! }
      travel_to(300.days.from_now.midday + 3.hours) { described_class.check! }
      expect(state).to eq('active')
      expect(audits('licence_state_changed')).to be_empty

      # The clock was put right: the old suspicion is no witness for a later one.
      described_class.check!
      travel_to(302.days.from_now) { described_class.check! }
      expect(described_class.fresh.details(installation.reload)).to include(state: 'active', clock_back: false)

      travel_to(303.days.from_now) { described_class.check! }
      expect(state).to eq('ended')
      expect(audits('licence_state_changed').pluck(:metadata)).to eq([{ 'from' => 'active', 'to' => 'ended' }])
    end

    it 'does not wait for the check to refuse once the date has passed' do
      licence!(ends_on: 5.days.from_now.to_date.iso8601)
      travel_to(40.days.from_now) { expect(described_class.refusal(:campaigns)).to eq(:licence_ended) }
    end

    it 'is shared through Redis, follows a new licence at once and does without Redis' do
      licence!(users: 5)
      installation.reload
      expect(described_class.shared(installation).limits).to include('users' => 5)
      expect(Omni::LicenceFile).not_to receive(:read)
      expect(described_class.shared(installation).state).to eq('active')

      RSpec::Mocks.space.proxy_for(Omni::LicenceFile).reset
      licence!(users: 6)
      expect(described_class.shared(installation.reload).limits).to include('users' => 6)
      [Redis::CannotConnectError, ConnectionPool::TimeoutError].each do |error|
        allow(Redis::Alfred).to receive(:get).and_raise(error)
        allow(Redis::Alfred).to receive(:set).and_raise(error)
        expect { described_class.check! }.not_to raise_error
        expect(described_class.shared(installation).limits).to include('users' => 6)
      end
    end
  end

  describe Omni::LicenceCheckJob do
    it 'is queued when a server process starts, not by a task, and never fails the start' do
      expect { described_class.at_start }.not_to have_enqueued_job
      stub_const('Rails::Server', Class.new)
      expect { described_class.at_start }.to have_enqueued_job.on_queue('housekeeping')
      allow(described_class).to receive(:perform_later).and_raise(Redis::CannotConnectError)
      expect { described_class.at_start }.not_to raise_error
    end
  end
end
