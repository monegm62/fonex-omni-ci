# frozen_string_literal: true

require_relative '../../../../omni_owner_helper'

RSpec.describe 'Omni API v1 — backups and alerts of the installation', type: :request do
  include_context 'with an installation owner'

  let(:url) { '/api/omni/v1/installation/backup' }
  let(:row) { Omni::BackupSetting.current }

  def send_to(path, body = {}, verb: :put, headers: owner_headers)
    public_send(verb, "#{url}#{path}", params: body, headers: headers, as: :json)
    response.parsed_body['backup'] || response.parsed_body['error']
  end

  it 'starts with nothing chosen' do
    get url, headers: owner_headers
    expect(response.parsed_body['backup'])
      .to include('place' => nil, 'emails' => [], 'password_chosen_at' => nil, 'server' => {}, 'server_silent' => false,
                  'mail_server' => false)
  end

  it 'says when the server has not written for a while' do
    row.update!(server_seen_at: 14.minutes.ago)
    get url, headers: owner_headers
    expect(response.parsed_body.dig('backup', 'server_silent')).to be(false)
    row.update!(server_seen_at: 16.minutes.ago)
    get url, headers: owner_headers
    expect(response.parsed_body.dig('backup', 'server_silent')).to be(true)
  end

  it 'is closed to an Admin' do
    admin = member_headers('boss@demo.local', 'admin')
    expect(send_to('/password', { password: 'a' * 12, password_confirmation: 'a' * 12 }, headers: admin)).to eq('forbidden')
    expect(send_to('/place', { place: 's3' }, headers: admin)).to eq('forbidden')
    expect(row.encrypted_recovery).to be_nil
  end

  describe 'the place' do
    let(:storage) do
      { place: 's3', endpoint: 's3.example.com', bucket: 'demo-bucket', folder: 'a/b/', access_key: 'DEMOKEY', secret: 'demo-secret' }
    end
    let(:nas) { { place: 'ssh', address: 'nas.example.com', user: 'demo', folder: 'backups' } }

    it 'asks the server for a test with each change, and keeps the secret encrypted' do
      saved = send_to('/place', storage)
      expect(saved).to include('place' => 's3', 'place_test' => 1, 'secret_set' => true,
                               'settings' => { 'endpoint' => 'https://s3.example.com', 'bucket' => 'demo-bucket', 'folder' => 'a/b',
                                               'access_key' => 'DEMOKEY' })
      expect(response.body).not_to include('demo-secret')
      expect(Omni::SecretBox.decrypt_string(row.encrypted_place_secret)).to eq('demo-secret')
      expect(send_to('/place/test', verb: :post)).to include('place_test' => 2)
      expect(Omni::AuditLog.where('action LIKE ?', 'installation.backup_%').map(&:attributes).to_json).not_to match(/demo-secret|DEMOKEY/)
    end

    it 'never sends the secret to another storage than it was typed for' do
      send_to('/place', storage)
      expect(send_to('/place', storage.merge(secret: '', bucket: 'other-bucket'))).to include('secret_set' => true)
      expect(send_to('/place', storage.merge(secret: '', endpoint: 'evil.example.com'))).to eq('secret_required')
      expect(send_to('/place', { place: 'folder', folder: '/mnt/backup' })).to include('secret_set' => false)
    end

    it 'refuses what the scripts would refuse' do
      ['$(id)', '-oProxyCommand=id', "a\nb", '../x', '/mnt/../etc', 'a b', 'é'].each do |bad|
        expect(send_to('/place', { place: 'folder', folder: bad })).to eq('invalid_folder')
        expect(send_to('/place', nas.merge(address: bad))).to eq('invalid_address')
        expect(send_to('/place', nas.merge(user: bad))).to eq('invalid_user')
        expect(send_to('/place', storage.merge(bucket: bad))).to eq('invalid_bucket')
      end
      expect(send_to('/place', { place: 'ftp' })).to eq('invalid_place')
      expect(send_to('/place/test', verb: :post)).to eq('no_place')
      expect(row.place_test).to eq(0)
    end

    it 'can go back to this server only' do
      send_to('/place', { place: 'folder', folder: '/mnt/backup' })
      expect(send_to('/place', { place: '' })).to include('place' => nil, 'settings' => {})
    end

    it 'trusts another server only under the fingerprint that was shown for this address' do
      print = "SHA256:#{'A' * 43}"
      send_to('/place', nas)
      expect(send_to('/place/host', { fingerprint: print })).to eq('host_key_changed')

      row.update!(server_state: { fingerprint: { host: 'nas.example.com:22', print: print } })
      expect(send_to('/place/host', { fingerprint: "SHA256:#{'B' * 43}" })).to eq('host_key_changed')
      expect(send_to('/place/host', { fingerprint: print })).to include('host_key_confirmed' => true, 'place_test' => 2)

      expect(send_to('/place', nas.merge(user: 'other'))).to include('host_key_confirmed' => true)
      expect(send_to('/place', nas.merge(address: 'nas2.example.com'))).to include('host_key_confirmed' => false)
      expect(send_to('/place/host', { fingerprint: print })).to eq('host_key_changed')
    end
  end

  it 'takes one or more addresses for the alerts, and a test only when there is one' do
    expect(send_to('/emails/test', verb: :post)).to eq('no_address')
    expect(send_to('/emails', { emails: ['one@example.com', ' two@example.com ', 'one@example.com', ''] }))
      .to include('emails' => ['one@example.com', 'two@example.com'])
    expect(send_to('/emails/test', verb: :post)).to include('alert_test' => 1)
    ['x', "a@example.com\nBcc: b@example.com", '-x@example.com', 'a"@example.com'].each do |bad|
      expect(send_to('/emails', { emails: [bad] })).to eq('invalid_email')
    end
    expect(send_to('/emails', { emails: Array.new(11) { |i| "p#{i}@example.com" } })).to eq('too_many_emails')
    expect(send_to('/emails', { emails: [] })).to include('emails' => [])
  end

  it 'encrypts so that the script on the server can open it' do
    opener = Rails.root.join('../deploy/lib-owner.sh').read[/<<'RUBY'\n(.*?)^RUBY$/m, 1]
    sealed = { secret: Omni::SecretBox.encrypt_string('demo "secret" é', key: 'demo key'), mail: nil, recovery: 'v1:AAAA' }
    opened, status = Open3.capture2({ 'OMNI_SECRETS_KEY' => ' demo key ', 'OMNI_SECRETS_KEY_FILE' => nil }, RbConfig.ruby, '-e', opener,
                                    stdin_data: sealed.to_json)
    expect(status).to be_success
    expect(JSON.parse(opened)).to eq('secret' => 'demo "secret" é', 'mail' => nil, 'recovery' => nil)
  end

  describe 'the recovery password' do
    let(:password) { 'my demo password' }

    def choose(text, again = text)
      send_to('/password', { password: text, password_confirmation: again })
    end

    it 'keeps only what locks a backup, encrypted' do
      expect(choose(password)).to include('password_chosen_at' => be_present)
      kept = Omni::SecretBox.decrypt_json(row.encrypted_recovery)
      expect(kept.keys).to match_array(%w[salt public seal n r p chosen_at])

      first = row.encrypted_recovery
      choose('another password')
      expect(row.reload.encrypted_recovery).not_to eq(first)
      stored = [row.attributes.to_json, kept.to_json, Omni::AuditLog.all.map(&:attributes).to_json, response.body].join
      expect(stored).not_to match(/demo password|another password/)
      expect(Omni::AuditLog.where(action: 'installation.backup_recovery_password_changed', actor_user_id: owner.id).count).to eq(2)
    end

    it 'is saved only when a box locked with what is stored opens with it' do
      other = Omni::RecoveryPassword.lock('another password')
      expect(Omni::RecoveryPassword.opens?('another password', other.stringify_keys)).to be(true)
      expect(Omni::RecoveryPassword.opens?(password, other.stringify_keys)).to be(false)

      allow(Omni::RecoveryPassword).to receive(:lock).and_return(other)
      expect(choose(password)).to eq('password_not_proved')
      expect(row.reload.encrypted_recovery).to be_nil
    end

    it 'is in no log' do
      filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
      expect(filter.filter('password' => password, 'password_confirmation' => password, 'secret' => 'x', 'access_key' => 'y').values.uniq)
        .to eq(['[FILTERED]'])
    end

    it 'has 12 characters or more and is typed twice alike' do
      expect(choose('short')).to eq('password_short')
      expect(choose("#{'a' * 11}   ")).to eq('password_short')
      expect(choose(password, 'my demo passwort')).to eq('password_differs')
      expect(choose("a\u0000#{password}")).to eq('password_invalid')
      expect(choose('a' * 201)).to eq('password_invalid')
      expect(row.recovery_chosen_at).to be_nil
    end

    it 'gives the same as the script on a new server' do
      vector = JSON.parse(Rails.root.join('../deploy/tests/recovery-vector.json').read)
      locked = Omni::RecoveryPassword.lock(vector['password'], salt: vector['salt'].unpack1('m0'))
      expect(locked.slice(:public, :seal, :n, :r, :p).stringify_keys).to eq(vector.slice('public', 'seal', 'n', 'r', 'p'))
    end
  end
end
