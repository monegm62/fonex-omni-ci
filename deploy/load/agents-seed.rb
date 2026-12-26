# agents-seed.rb [agents] [conversations]: one invented company with a day of chats, for agents.py. A throwaway database only.
abort 'This database has companies in it.' if Account.exists?
ActiveRecord::Base.logger = nil
agents, chats = [ARGV[0] || 100, ARGV[1] || 10_000].map(&:to_i)
company = Account.create!(name: 'Load Demo')
Omni::WorkspaceSetting.create!(account: company, timezone: 'Africa/Cairo', default_locale: 'en', supported_locales: %w[en ar])
channel = Omni::ChannelProvisioner.new(account: company).create!(kind: 'webchat', attrs: { name: 'Web', tag: 'web' })
people = Array.new(agents) do |i|
  user = Omni::UserProvisioner.find_or_create!(email: "agent#{i}@load.test", name: "Agent #{i}")
  Omni::WorkspaceMembership.create!(account: company, user: user, role: i < 5 ? 'supervisor' : 'agent')
  AccountUser.create!(account: company, user: user, role: :agent)
  user
end
groups = people.each_slice([agents / 5, 1].max).map.with_index do |slice, i|
  Omni::WorkgroupManager.new(account: company).create!(attrs: { name: "Group #{i}", priority: i + 1, member_ids: slice.map(&:id),
                                                                inbox_ids: i.zero? ? [channel.inbox_id] : [] })
end
people.each { |user| InboxMember.find_or_create_by!(inbox: channel.inbox, user: user) }

day = 24.hours.ago
chats.times.each_slice(1000) do |slice|
  times = slice.map { |n| day + (n * 86_400.0 / chats) }
  contacts = Contact.insert_all!(slice.zip(times).map { |n, at| { account_id: company.id, name: "Customer #{n}", created_at: at, updated_at: at } }, returning: :id).rows.flatten
  links = ContactInbox.insert_all!(contacts.map { |id| { contact_id: id, inbox_id: channel.inbox_id, source_id: SecureRandom.uuid, pubsub_token: SecureRandom.uuid, created_at: day, updated_at: day } }, returning: :id).rows.flatten
  rows = slice.each_with_index.map do |n, i|
    { account_id: company.id, inbox_id: channel.inbox_id, contact_id: contacts[i], contact_inbox_id: links[i], assignee_id: people[n % agents].id, team_id: groups[n % agents / [agents / 5, 1].max]&.chatwoot_team_id,
      status: n >= chats - (agents * 20) ? 0 : 1, uuid: SecureRandom.uuid, additional_attributes: {}, custom_attributes: {}, last_activity_at: times[i], waiting_since: times[i], status_changed_at: times[i], created_at: times[i], updated_at: times[i] }
  end
  talks = Conversation.insert_all!(rows, returning: :id).rows.flatten
  Message.insert_all!(talks.each_with_index.flat_map do |id, i|
    Array.new(8) { |m| { account_id: company.id, inbox_id: channel.inbox_id, conversation_id: id, message_type: m % 2, content: "Is the blue one in stock? #{m}", private: false, status: 0, content_type: 0, content_attributes: {}, created_at: times[i] + (m * 40), updated_at: times[i] + (m * 40) } }
  end)
end
ActiveRecord::Base.connection.execute('ANALYZE')
puts "SEEDED #{{ company: company.id, agents: people.map(&:email), widget: channel.inbox.channel.website_token }.to_json}"
