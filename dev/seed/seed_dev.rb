# frozen_string_literal: true

# Deterministic fake development seed for Fonex Omni Phase 0.
# Run inside chatwoot/: `bundle exec rails runner ../dev/seed/seed_dev.rb`
# Contains strictly fictional demo records — zero real customer data.

puts '[Fonex Omni Seed] Seeding demo workspaces and users...'

acme = Account.find_or_create_by!(name: 'Acme Demo')
northstar = Account.find_or_create_by!(name: 'Northstar Retail Demo')

[
  {
    account: acme,
    branding: {
      'product_name' => 'Fonex Omni',
      'primary_color' => '#1B2559',
      'primary_dark_color' => '#131B45',
      'accent_color' => '#FFC531',
      'workspace_website' => 'https://acme.demo.local'
    },
    default_locale: 'en',
    supported_locales: %w[en ar],
    timezone: 'UTC'
  },
  {
    account: northstar,
    branding: {
      'product_name' => 'Fonex Omni',
      'primary_color' => '#1B2559',
      'primary_dark_color' => '#131B45',
      'accent_color' => '#FFC531',
      'workspace_website' => 'https://northstar.demo.local'
    },
    default_locale: 'ar',
    supported_locales: %w[en ar],
    timezone: 'Africa/Cairo'
  }
].each do |ws_cfg|
  setting = Omni::WorkspaceSetting.find_or_initialize_by(account_id: ws_cfg[:account].id)
  setting.assign_attributes(
    branding: ws_cfg[:branding],
    default_locale: ws_cfg[:default_locale],
    supported_locales: ws_cfg[:supported_locales],
    timezone: ws_cfg[:timezone]
  )
  setting.save!
end

issuer = ENV.fetch('OMNI_OIDC_ISSUER', 'http://localhost:8088/auth/realms/fonex-omni')

demo_users = [
  {
    email: 'admin@demo.local',
    name: 'Admin Demo',
    omni_role: 'admin',
    cw_role: :administrator,
    locale: 'en',
    accounts: [acme, northstar]
  },
  {
    email: 'supervisor@demo.local',
    name: 'Supervisor Demo',
    omni_role: 'supervisor',
    cw_role: :agent,
    locale: 'en',
    accounts: [acme]
  },
  {
    email: 'agent@demo.local',
    name: 'Agent Demo',
    omni_role: 'agent',
    cw_role: :agent,
    locale: 'ar',
    accounts: [acme]
  }
]

# The installation owner: a member of no workspace.
owner = User.find_or_initialize_by(email: 'owner@demo.local')
if owner.new_record?
  owner.name = owner.display_name = 'Owner Demo'
  owner.password = "DevSeed!#{SecureRandom.hex(12)}"
  owner.skip_confirmation!
  owner.save!
end
Omni::Installation.current.update!(owner_user_id: owner.id)

demo_users.each do |u|
  user = User.find_or_initialize_by(email: u[:email])
  if user.new_record?
    user.name = u[:name]
    user.display_name = u[:name]
    user.password = "DevSeed!#{SecureRandom.hex(12)}"
    user.confirmed_at = Time.current
    user.skip_confirmation! if user.respond_to?(:skip_confirmation!)
    user.save!
  end

  u[:accounts].each do |acct|
    au = AccountUser.find_or_initialize_by(account_id: acct.id, user_id: user.id)
    au.role = u[:cw_role]
    au.save!

    membership = Omni::WorkspaceMembership.find_or_initialize_by(account_id: acct.id, user_id: user.id)
    membership.role = u[:omni_role]
    membership.save!
  end

  identity = Omni::OidcIdentity.find_or_initialize_by(user_id: user.id)
  identity.assign_attributes(
    issuer: issuer,
    subject: identity.subject.presence || "seed-#{u[:omni_role]}-#{user.id}",
    omni_role: u[:omni_role],
    preferred_locale: u[:locale],
    last_synced_at: Time.current
  )
  identity.save!
end

# Phase 1: Seed workspace license limits & fictional demo channels for Acme Demo
Omni::License.find_or_create_by!(account_id: acme.id) do |lic|
  lic.plan_name = 'self_hosted'
  lic.seats_limit = 25
  lic.monthly_conversation_limit = 50_000
  lic.channel_limits = Omni::License::DEFAULT_CHANNEL_LIMITS
end

provisioner = Omni::ChannelProvisioner.new(account: acme)

unless Omni::ChannelConfig.exists?(account_id: acme.id, tag: 'Acme_Webchat')
  provisioner.create!(
    kind: 'webchat',
    attrs: {
      name: 'Acme Online Support',
      tag: 'Acme_Webchat',
      brand_label: 'Acme Demo',
      website_url: 'https://acme.demo.local',
      widget_settings: {
        appearance: {
          primary_color: '#1B2559',
          bubble_color: '#1B2559',
          header_title: 'Acme Online Support',
          welcome_tagline: 'We typically reply in a few minutes.',
          welcome_message: 'Hello! Welcome to Acme Online Support. How can we help today?',
          show_powered_by: true
        },
        position: { side: 'left', side_spacing: 24, bottom_spacing: 24, z_index: 9999 },
        security: { allowed_domains: '', hmac_mandatory: false },
        advanced: { enable_attachments: true, enable_emoji_picker: true, enable_language_selector: true }
      }
    }
  )
end

unless Omni::ChannelConfig.exists?(account_id: acme.id, tag: 'Acme_Support_Email')
  provisioner.create!(
    kind: 'email',
    attrs: {
      name: 'Acme Support Email',
      tag: 'Acme_Support_Email',
      brand_label: 'support@acme.demo.local',
      email: 'support@acme.demo.local'
    }
  )
end

unless Omni::ChannelConfig.exists?(account_id: acme.id, tag: 'Acme_FB_Comments')
  provisioner.create!(
    kind: 'facebook_comments',
    attrs: {
      name: 'Acme Facebook Comments',
      tag: 'Acme_FB_Comments',
      brand_label: 'Acme Demo Page',
      page_id: 'demo-fb-page-1001',
      page_access_token: 'demo-dev-token-only',
      app_secret: 'demo-dev-app-secret'
    }
  )
end

# Phase 2: Seed demo Not Ready Reasons, Conversation Labels, and Workgroups for Acme Demo
['Break', 'Lunch', 'Training', 'Follow Up', 'Technical Issue'].each_with_index do |name, idx|
  Omni::NotReadyReason.find_or_create_by!(account_id: acme.id, name: name) do |r|
    r.position = idx + 1
  end
end

[
  { title: 'Order Inquiry', color: '#1B2559' },
  { title: 'Shipping Delay', color: '#FE7312' },
  { title: 'VIP Customer', color: '#1AB296' },
  { title: 'Billing Support', color: '#3B82F6' },
  { title: 'Escalated', color: '#DC3545' }
].each_with_index do |lbl, idx|
  Omni::ConversationLabel.find_or_create_by!(account_id: acme.id, title: lbl[:title]) do |c|
    c.color = lbl[:color]
    c.position = idx + 1
  end
end

wg_manager = Omni::WorkgroupManager.new(account: acme)
admin_u = User.find_by(email: 'admin@demo.local')
sup_u = User.find_by(email: 'supervisor@demo.local')
agent_u = User.find_by(email: 'agent@demo.local')
webchat_ch = Omni::ChannelConfig.find_by(account_id: acme.id, tag: 'Acme_Webchat')
fb_cmt_ch = Omni::ChannelConfig.find_by(account_id: acme.id, tag: 'Acme_FB_Comments')

unless Omni::Workgroup.exists?(account_id: acme.id, name: 'Acme Web Support')
  wg_manager.create!(
    attrs: {
      name: 'Acme Web Support',
      description: 'Primary website support queue for Acme Demo customers.',
      priority: 1,
      allow_agent_readiness: true,
      routing_strategy: 'least_busy',
      max_concurrent_conversations: 5,
      handover_timeout_sec: 60,
      member_ids: [sup_u&.id, agent_u&.id].compact,
      inbox_ids: [webchat_ch&.inbox_id].compact
    },
    actor: admin_u
  )
end

unless Omni::Workgroup.exists?(account_id: acme.id, name: 'Acme Social Care')
  wg_manager.create!(
    attrs: {
      name: 'Acme Social Care',
      description: 'Handles social comments and DMs.',
      priority: 3,
      allow_agent_readiness: false,
      routing_strategy: 'round_robin',
      max_concurrent_conversations: 4,
      handover_timeout_sec: 90,
      member_ids: [agent_u&.id].compact,
      inbox_ids: [fb_cmt_ch&.inbox_id].compact
    },
    actor: admin_u
  )
end

# Phase 3: Seed fictional canned responses, sample conversations, and a ticket for Acme Demo
[
  { short_code: 'greet', content: 'Hello! Thank you for contacting Acme Demo Support. How can I assist you today?' },
  { short_code: 'shipping', content: 'Your order is currently in transit and will arrive within 2-3 business days.' },
  { short_code: 'closing', content: 'Thank you for reaching out! Please let us know if you need anything else.' }
].each do |cr|
  CannedResponse.find_or_create_by!(account_id: acme.id, short_code: cr[:short_code]) do |rec|
    rec.content = cr[:content]
  end
end

if webchat_ch && agent_u && Conversation.where(account_id: acme.id).none?
  web_wg = Omni::Workgroup.find_by(account_id: acme.id, name: 'Acme Web Support')
  c1 = Contact.find_or_create_by!(account_id: acme.id, email: 'layla.hassan@example.test') do |c|
    c.name = 'Layla Hassan'
    c.phone_number = '+15550101001'
    c.additional_attributes = { 'country' => 'Egypt', 'preferred_language' => 'ar', 'gender' => 'Female' }
  end
  ci1 = ContactInbox.find_or_create_by!(contact: c1, inbox: webchat_ch.inbox) { |r| r.source_id = 'seed-web-1001' }
  conv1 = Conversation.create!(
    account: acme, inbox: webchat_ch.inbox, contact: c1, contact_inbox: ci1,
    assignee: agent_u, team_id: web_wg&.chatwoot_team_id, status: :open
  )
  conv1.update_labels(%w[order_inquiry vip_customer])
  conv1.messages.create!(account: acme, inbox: webchat_ch.inbox, sender: c1, message_type: :incoming,
                         content: 'Hello, can you confirm the delivery window for order #AC-4012?')
  conv1.messages.create!(account: acme, inbox: webchat_ch.inbox, sender: agent_u, message_type: :outgoing,
                         content: 'Hello Layla! Let me check order #AC-4012 for you right now.')
  conv1.messages.create!(account: acme, inbox: webchat_ch.inbox, sender: sup_u || admin_u, message_type: :outgoing,
                         private: true, content: 'VIP account — prioritize expedited courier check.',
                         content_attributes: { 'omni_kind' => 'whisper' })
  Omni::TicketService.new(account: acme, user: agent_u, role: 'agent').create!(
    conversation_id: conv1.id, subject: 'Confirm courier window for #AC-4012',
    description_html: '<p>Customer requested same-day delivery confirmation.</p>',
    priority: 'high', category: 'Shipping'
  )
end

# Phase 4: Seed fictional Realtime Monitor agent presence states & varied interaction statuses
if acme && agent_u && sup_u && admin_u
  state_svc = Omni::AgentStateService.new(account: acme)
  unless Omni::AgentState.exists?(account_id: acme.id, user_id: agent_u.id)
    state_svc.transition!(user: agent_u, state: 'ready', source: 'user')
  end
  break_reason = Omni::NotReadyReason.find_by(account_id: acme.id, name: 'Break')
  if break_reason && !Omni::AgentState.exists?(account_id: acme.id, user_id: sup_u.id)
    state_svc.transition!(user: sup_u, state: 'not_ready', not_ready_reason_id: break_reason.id, source: 'user')
  end
  unless Omni::AgentState.exists?(account_id: acme.id, user_id: admin_u.id)
    state_svc.transition!(user: admin_u, state: 'offline', source: 'user')
  end
end

# Phase 5: Seed fictional Contact Tags (::Label), Contacts, FAQs (EN/AR), Saved Filter & Custom Field Template
if acme && admin_u
  %w[vip enterprise retail].each do |tag_title|
    Label.find_or_create_by!(account_id: acme.id, title: tag_title) do |l|
      l.color = '#1B2559'
      l.show_on_sidebar = true
    end
  end

  if Omni::Faq.for_account(acme.id).none?
    [
      { language: 'en', title: 'Store Hours', answer: 'Our support desks are open Sunday to Thursday, 9:00 AM to 6:00 PM.' },
      { language: 'en', title: 'Return Policy', answer: 'Unopened items can be returned within 14 days with your order receipt.' },
      { language: 'ar', title: 'ساعات العمل', answer: 'مكاتب الدعم متاحة من الأحد إلى الخميس من الساعة 9 صباحًا حتى 6 مساءً.' },
      { language: 'ar', title: 'سياسة الاسترجاع', answer: 'يمكن استرجاع المنتجات خلال 14 يومًا مع فاتورة الشراء.' }
    ].each do |f|
      Omni::Faq.create!(account: acme, created_by_user: admin_u, updated_by_user: admin_u, **f)
    end
  end

  unless Omni::TicketSavedFilter.for_account(acme.id).exists?(name: 'Urgent Open Queue', is_shared: true)
    Omni::TicketSavedFilter.create!(
      account: acme, created_by_user: admin_u, name: 'Urgent Open Queue',
      is_shared: true, filters: { status: 'open', priority: 'urgent' }
    )
  end
end

# Phase 6 (dev-only): Seed fictional Shift + Schedule for Adherence and Arabic FTS sample message (no demo orders in prod)
if acme && agent_u && !Rails.env.production?
  shift = Omni::Shift.for_account(acme.id).find_or_create_by!(name: 'Morning Support Shift') do |s|
    s.timezone = 'Africa/Cairo'
    s.start_time = '09:00'
    s.end_time = '17:00'
    s.break_allowance_min = 60
    s.days_of_week = [0, 1, 2, 3, 4]
  end
  unless Omni::ShiftSchedule.for_account(acme.id).exists?(user_id: agent_u.id)
    Omni::ShiftSchedule.create!(
      account: acme, shift: shift, user: agent_u, effective_from: Date.current - 7.days
    )
  end
end

puts "[Fonex Omni Seed] Done. Accounts: #{Account.count}, Channels: #{Omni::ChannelConfig.count}, Workgroups: #{Omni::Workgroup.count}, Conversations: #{Conversation.count}"
