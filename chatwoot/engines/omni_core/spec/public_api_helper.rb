# frozen_string_literal: true

require_relative 'omni_spec_helper'

# A workspace with the public API On, a web chat conversation, and calls with a key.
module PublicApiHelper
  BASE = '/api/omni/public/v1'

  def workspace_with_api(name, enabled: true)
    Account.create!(name: name).tap do |account|
      Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id).update!(public_api_enabled: enabled)
    end
  end

  def key_maker
    @key_maker ||= User.create!(name: 'Key Maker', email: 'key.maker@example.test', password: 'Key-Maker-Password1!')
  end

  # => the full key
  def key_for(account, *permissions, **attributes)
    Omni::ApiKey.issue!(account: account, user: key_maker, name: 'Online store', permissions: permissions, **attributes).last
  end

  def call_api(verb, path, key: nil, body: nil, idempotency: SecureRandom.uuid, headers: {}, address: nil)
    sent = { 'Authorization' => key && "Bearer #{key}", 'Idempotency-Key' => (idempotency unless verb == :get) }.compact.merge(headers)
    sent['CONTENT_TYPE'] ||= 'application/json' if body
    public_send(verb, "#{BASE}#{path}", params: body.is_a?(Hash) ? body.to_json : body, headers: sent,
                                        env: { 'REMOTE_ADDR' => address }.compact)
    response.parsed_body
  end

  def error_code
    response.parsed_body.dig('error', 'code')
  end

  def web_chat(account, name: 'Shop chat')
    Omni::ChannelProvisioner.new(account: account).create!(kind: 'webchat', attrs: { name: name, tag: "chat_#{SecureRandom.hex(3)}" }).inbox
  end

  def conversation_in(inbox, contact: nil, source_id: SecureRandom.uuid, **attributes)
    contact ||= Contact.create!(account: inbox.account, name: 'Demo Customer')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: source_id)
    Conversation.create!(account: inbox.account, inbox: inbox, contact: contact, contact_inbox: link, **attributes)
  end

  def message_in(conversation, content, **attributes)
    conversation.messages.create!({ account: conversation.account, inbox: conversation.inbox, sender: conversation.contact,
                                    message_type: :incoming, content: content }.merge(attributes))
  end
end

RSpec.configure do |config|
  config.include PublicApiHelper, :public_api
  config.before(:each, :public_api) do
    Redis::Alfred.with { |conn| conn.keys('omni:public_api:*').each { |key| conn.del(key) } }
    Redis::Alfred.with { |conn| conn.keys('omni:webhook:*').each { |key| conn.del(key) } }
  end
end
