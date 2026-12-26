# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Security review finding 12: channel tokens are not kept in clear beside our encrypted copy.
RSpec.describe 'Channel secrets at rest' do
  let!(:workspace) { Account.create!(name: 'Secrets Demo') }
  let(:secrets) do
    { 'api_key' => 'wa_token_clear_1', 'app_secret' => 'wa_app_clear_2', 'webhook_verify_token' => 'wa_verify_clear_3' }
  end
  let(:whatsapp) do
    channel = Channel::Whatsapp.new(
      account: workspace, phone_number: '+15550100061', provider: 'whatsapp_cloud',
      provider_config: secrets.merge('phone_number_id' => 'pn1', 'business_account_id' => 'waba1', 'source' => 'manual_setup_v2')
    )
    channel.define_singleton_method(:sync_templates) { nil }
    channel.save!(validate: false)
    Channel::Whatsapp.find(channel.id)
  end

  def stored(record, column)
    table = record.class.quoted_table_name
    record.class.connection.select_value("SELECT #{column}::text FROM #{table} WHERE id = #{record.id.to_i}")
  end

  def store_clear(record, column, value)
    record.class.connection.execute(
      record.class.sanitize_sql(["UPDATE #{record.class.quoted_table_name} SET #{column} = ? WHERE id = ?", value, record.id])
    )
  end

  it 'has a key in this environment' do
    expect(Chatwoot.encryption_configured?).to be(true)
  end

  it 'encrypts the WhatsApp secrets inside provider_config and reads them back' do
    expect(stored(whatsapp, 'provider_config')).not_to include(*secrets.values)
    expect(stored(whatsapp, 'provider_config')).to include('pn1', 'waba1')
    expect(whatsapp.provider_config).to include(secrets)
    expect(whatsapp.inspect).not_to include(*secrets.values)
    expect(whatsapp.changed?).to be(false)
  end

  it 'encrypts e-mail passwords, page tokens, webhook secrets and our verify token' do
    email = Channel::Email.create!(account: workspace, email: 'a@secrets.local', imap_password: 'imap_clear_4',
                                   provider_config: { 'refresh_token' => 'refresh_clear_5' })
    stub_request(:post, %r{graph\.facebook\.com/.*/subscribed_apps}).to_return(status: 200, body: '{}')
    page = Channel::FacebookPage.create!(account: workspace, page_id: 'p1', page_access_token: 'page_clear_6',
                                         user_access_token: 'user_clear_7')
    api = Channel::Api.create!(account: workspace)
    inbox = Inbox.create!(account: workspace, name: 'Comments', channel: api)
    config = Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'facebook_comments',
                                         tag: 'fbc', webhook_verify_token: 'verify_clear_8')

    expect(stored(email, 'imap_password')).not_to include('imap_clear_4')
    expect(stored(email, 'provider_config')).not_to include('refresh_clear_5')
    expect(stored(page, 'page_access_token')).not_to include('page_clear_6')
    expect(stored(page, 'user_access_token')).not_to include('user_clear_7')
    expect(stored(api, 'secret')).not_to include(api.reload.secret)
    expect(stored(config, 'webhook_verify_token')).not_to include('verify_clear_8')
    expect(config.reload.webhook_verify_token).to eq('verify_clear_8')
  end

  it 'reads rows written before encryption and the one-off task encrypts them, twice without harm' do
    email = Channel::Email.create!(account: workspace, email: 'b@secrets.local')
    store_clear(email, 'smtp_password', 'smtp_old_clear')
    store_clear(whatsapp, 'provider_config', secrets.merge('phone_number_id' => 'pn1').to_json)

    expect(Channel::Email.find(email.id).smtp_password).to eq('smtp_old_clear')
    expect(Channel::Whatsapp.find(whatsapp.id).provider_config).to include(secrets)

    2.times { Omni::ChannelSecretsEncryptor.call }

    expect(stored(email, 'smtp_password')).not_to include('smtp_old_clear')
    expect(stored(whatsapp, 'provider_config')).not_to include(*secrets.values)
    expect(Channel::Email.find(email.id).smtp_password).to eq('smtp_old_clear')
    expect(Channel::Whatsapp.find(whatsapp.id).provider_config).to include(secrets)
  end

  # Whoever reads it could write into the web chat as any known customer.
  it 'encrypts the key that proves a visitor, and an old clear one still proves until the task has run' do
    config = Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Web', tag: 'web' })
    widget = config.inbox.channel
    api = Channel::Api.create!(account: workspace)
    [widget, api].each { |channel| expect(stored(channel, 'hmac_token')).not_to include(channel.reload.hmac_token) }

    store_clear(widget, 'hmac_token', 'old-clear-key')
    proof = OpenSSL::HMAC.hexdigest('SHA256', 'old-clear-key', 'customer-1')
    proven = lambda do
      key = Channel::WebWidget.find(widget.id).hmac_token
      Omni::WidgetSecurity.valid_hmac?(hmac_token: key, identifier: 'customer-1', identifier_hash: proof)
    end
    expect(proven.call).to be(true)
    Omni::ChannelSecretsEncryptor.call
    expect(stored(widget, 'hmac_token')).not_to include('old-clear-key')
    expect(proven.call).to be(true)

    widget.reload.regenerate_hmac_token
    expect(proven.call).to be(false)
  end

  it 'keeps a key that somebody renews between the reading and the writing, and passes over a channel that is deleted then' do
    widget = Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Web', tag: 'web' }).inbox.channel
    store_clear(widget, 'hmac_token', 'old-clear-key')
    store_clear(whatsapp, 'provider_config', secrets.to_json)
    page = Channel::Api.create!(account: workspace)
    [widget, whatsapp, page].each { |row| allow(row.class).to receive(:find_each).and_yield(row.class.find(row.id)) }
    store_clear(widget, 'hmac_token', 'renewed-key')
    store_clear(whatsapp, 'provider_config', secrets.merge('api_key' => 'renewed-token').to_json)
    Channel::Api.where(id: page.id).delete_all

    Omni::ChannelSecretsEncryptor.call

    expect(Channel::WebWidget.find(widget.id).hmac_token).to eq('renewed-key')
    expect(Channel::Whatsapp.find(whatsapp.id).provider_config['api_key']).to eq('renewed-token')
    expect(stored(widget, 'hmac_token')).not_to include('renewed-key')
  end

  it 'still notes a refused token once, for an encrypted and for an old clear row' do
    inbox = Inbox.create!(account: workspace, name: 'WA', channel: whatsapp)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'wa')

    expect(Omni::WhatsappTokenAlert.call(whatsapp.reload)).to be(true)
    store_clear(whatsapp, 'provider_config', secrets.to_json)
    expect(Omni::WhatsappTokenAlert.call(Channel::Whatsapp.find(whatsapp.id))).to be(true)
    expect(Omni::WhatsappTokenAlert.call(Channel::Whatsapp.find(whatsapp.id))).to be(false)
  end
end
