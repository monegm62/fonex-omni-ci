# Invented data only. The network of this stack has no way out.
ActiveRecord::Base.logger = nil
account = Account.create!(name: 'Load Demo')
Omni::WorkspaceSetting.create!(account: account)
channel = Channel::Whatsapp.new(account: account, phone_number: '+15550000001', provider: 'whatsapp_cloud',
                                provider_config: { 'api_key' => 'x', 'phone_number_id' => '1', 'business_account_id' => '1', 'webhook_verify_token' => 'x' })
# Nothing here may call Meta: no template sync, no webhook set-up.
%i[sync_templates setup_webhooks validate_provider_config].each { |name| channel.define_singleton_method(name) { |*| nil } }
channel.save!(validate: false)
inbox = Inbox.create!(name: 'WhatsApp', account: account, channel: channel)
20.times do |i|
  user = User.new(name: "Agent #{i}", email: "agent#{i}@load.test", password: "Aa1!#{SecureRandom.hex(12)}", confirmed_at: Time.current)
  user.skip_confirmation! if user.respond_to?(:skip_confirmation!)
  user.save!
  AccountUser.create!(account: account, user: user, role: :agent)
  InboxMember.create!(inbox: inbox, user: user)
end
puts "SEEDED inbox=#{inbox.id}"
