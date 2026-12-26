# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# The clock rules written in app/services/omni/sla.rb, one example each.
RSpec.describe Omni::Sla do
  include ActiveSupport::Testing::TimeHelpers

  let!(:account) { Account.create!(name: 'Acme SLA') }
  let!(:setting) { Omni::WorkspaceSetting.create!(account_id: account.id, sla_enabled: true, timezone: 'UTC') }
  let!(:channel) { Omni::ChannelProvisioner.new(account: account).create!(kind: 'webchat', attrs: { name: 'SLA chat', tag: 'sla_web' }) }
  let!(:agent) { person('Sami', 'agent') }
  # A Monday, 10:00 UTC.
  let(:monday) { Time.utc(2027, 1, 4, 10, 0, 0) }

  around { |example| travel_to(monday) { example.run } }

  def person(name, role)
    user = User.create!(name: name, email: "#{name.downcase}.sla@example.test", password: 'Sla-Test-Password1!')
    AccountUser.create!(account: account, user: user)
    Omni::WorkspaceMembership.create!(account_id: account.id, user_id: user.id, role: role)
    InboxMember.create!(inbox: channel.inbox, user: user)
    user
  end

  def policy(**attrs)
    Omni::SlaPolicy.create!({ account: account, name: 'Standard', first_response_min: 30, next_response_min: 20,
                              resolution_min: 240 }.merge(attrs))
  end

  def hours(open: '09:00', close: '17:00', closed: %w[fri sat])
    days = Omni::WorkingHours::DAYS.index_with { |day| closed.include?(day) ? nil : { 'open' => open, 'close' => close } }
    { 'mode' => 'different', 'days' => days }
  end

  def workgroup(name, schedule = nil)
    team = Team.create!(account: account, name: name.downcase)
    Omni::Workgroup.create!(account: account, name: name, chatwoot_team: team, work_availability: schedule)
  end

  def conversation(**attrs)
    contact = Contact.create!(account: account, name: 'Customer')
    inbox_link = ContactInbox.create!(contact: contact, inbox: channel.inbox, source_id: SecureRandom.hex(8))
    Conversation.create!({ account: account, inbox: channel.inbox, contact: contact, contact_inbox: inbox_link }.merge(attrs))
  end

  def customer_says(conv, text = 'Hello')
    conv.messages.create!(account: account, inbox: conv.inbox, sender: conv.contact, message_type: :incoming, content: text)
  end

  def person_says(conv, sender = agent, **attrs)
    conv.messages.create!({ account: account, inbox: conv.inbox, sender: sender, message_type: :outgoing, content: 'On it' }.merge(attrs))
  end

  def target(conv, kind)
    Omni::SlaTarget.where(conversation_id: conv.id, kind: kind).order(:id).last
  end

  def clock(conv)
    Omni::SlaConversation.find_by(conversation_id: conv.id)
  end

  it 'does nothing while the switch is Off' do
    setting.update!(sla_enabled: false)
    policy
    conv = conversation
    customer_says(conv)

    expect(Omni::SlaConversation.count).to eq(0)
    expect(Omni::SlaTarget.count).to eq(0)
  end

  it 'gives a comment channel no clock' do
    policy
    channel.update!(channel_kind: 'facebook_comments')
    conv = conversation
    customer_says(conv)

    expect(clock(conv)).to be_nil
  end

  it 'starts first response and resolution at the customer message, and a person answer meets first response' do
    policy
    conv = conversation
    customer_says(conv)

    expect(target(conv, 'first_response')).to have_attributes(state: 'running', due_at: monday + 30.minutes, warn_at: monday + 15.minutes)
    expect(target(conv, 'resolution').due_at).to eq(monday + 4.hours)
    expect(clock(conv)).to have_attributes(kind: 'first_response', due_at: monday + 30.minutes, answer_due_at: monday + 30.minutes)

    travel 10.minutes
    person_says(conv)

    expect(target(conv, 'first_response')).to have_attributes(state: 'met', user_id: agent.id, settled_at: monday + 10.minutes)
    expect(clock(conv)).to have_attributes(kind: 'resolution', answer_due_at: nil)
  end

  it 'does not count a bot answer, a private note or an automated message' do
    policy
    conv = conversation
    customer_says(conv)
    bot = AgentBot.create!(account: account, name: 'Helper')
    person_says(conv, bot)
    person_says(conv, agent, private: true)
    person_says(conv, agent, content_attributes: { 'automation_rule_id' => 1 })

    expect(target(conv, 'first_response').state).to eq('running')
  end

  it 'does not run the clock while a bot holds the conversation' do
    policy
    conv = conversation(status: :pending)
    customer_says(conv)
    expect(target(conv, 'first_response')).to have_attributes(state: 'paused', due_at: nil)
    expect(clock(conv)).to have_attributes(paused: true, due_at: nil)

    travel 2.hours
    conv.update!(status: :open)

    expect(target(conv, 'first_response')).to have_attributes(state: 'running', due_at: monday + 2.hours + 30.minutes)
  end

  it 'times next response from the first unanswered message' do
    policy
    conv = conversation
    customer_says(conv)
    person_says(conv)
    travel 1.hour
    customer_says(conv)
    travel 5.minutes
    customer_says(conv, 'Still there?')

    expect(target(conv, 'next_response')).to have_attributes(state: 'running', started_at: monday + 1.hour, due_at: monday + 80.minutes)
    expect(Omni::SlaTarget.where(conversation_id: conv.id, kind: 'next_response').count).to eq(1)
  end

  it 'records a miss when the answer comes after the due time' do
    policy
    conv = conversation
    customer_says(conv)
    travel 31.minutes
    person_says(conv)

    expect(target(conv, 'first_response')).to have_attributes(state: 'missed', breached_at: monday + 30.minutes)
  end

  it 'stops while snoozed and goes on with the time left after waking' do
    policy
    conv = conversation(assignee: agent)
    customer_says(conv)
    travel 10.minutes
    conv.update!(status: :snoozed, snoozed_until: 1.day.from_now)
    expect(target(conv, 'first_response')).to have_attributes(state: 'paused', remaining_sec: 20 * 60)
    expect(clock(conv).due_at).to be_nil

    travel 3.hours
    conv.update!(status: :open)

    expect(target(conv, 'first_response').due_at).to eq(Time.current + 20.minutes)
    expect(target(conv, 'resolution').due_at).to eq(Time.current + 230.minutes)
  end

  it 'keeps a late target late when the conversation is snoozed' do
    policy
    conv = conversation(assignee: agent)
    customer_says(conv)
    travel 40.minutes
    conv.update!(status: :snoozed, snoozed_until: 1.day.from_now)

    expect(clock(conv)).to have_attributes(due_at: monday + 30.minutes, paused: false)
  end

  it 'counts business hours only, over a weekend, in the workspace time zone' do
    setting.update!(work_availability: hours)
    policy(business_hours: true, first_response_min: 120, resolution_min: nil)
    travel_to(Time.utc(2027, 1, 7, 16, 0)) # Thursday, one hour before closing; Friday and Saturday are closed
    conv = conversation
    customer_says(conv)

    expect(target(conv, 'first_response').due_at).to eq(Time.utc(2027, 1, 10, 10, 0))
  end

  it 'counts round the clock when no hours are set' do
    policy(business_hours: true, first_response_min: 120)
    conv = conversation
    customer_says(conv)

    expect(target(conv, 'first_response').due_at).to eq(monday + 2.hours)
  end

  it 'moves running due times when the time zone changes' do
    setting.update!(work_availability: hours)
    policy(business_hours: true, first_response_min: 60)
    travel_to(Time.utc(2027, 1, 4, 8, 0))
    conv = conversation
    customer_says(conv)
    expect(target(conv, 'first_response').due_at).to eq(Time.utc(2027, 1, 4, 10, 0))

    perform_enqueued_jobs(only: Omni::SlaHoursChangedJob) { setting.update!(timezone: 'Etc/GMT-3') }

    # 08:00 UTC is 11:00 local: already open.
    expect(target(conv, 'first_response').due_at).to eq(Time.utc(2027, 1, 4, 9, 0))
    expect(clock(conv).due_at).to eq(Time.utc(2027, 1, 4, 9, 0))
  end

  it 'takes the new workgroup hours on transfer and keeps the time already used' do
    early = workgroup('Early', hours(open: '09:00', close: '17:00', closed: []))
    late = workgroup('Late', hours(open: '12:00', close: '20:00', closed: []))
    policy(business_hours: true, first_response_min: 60)
    conv = conversation(team: early.chatwoot_team)
    customer_says(conv)
    travel 20.minutes

    conv.update!(team: late.chatwoot_team)

    expect(target(conv, 'first_response')).to have_attributes(workgroup_id: late.id, due_at: Time.utc(2027, 1, 4, 12, 40))
  end

  it 'chooses the policy again on transfer and on a priority change, and not when a policy is edited' do
    sales = workgroup('Sales')
    urgent = policy(name: 'Urgent', first_response_min: 10, priorities: ['urgent'])
    for_sales = policy(name: 'Sales', first_response_min: 45, workgroup_ids: [sales.id], position: 1)
    standard = policy(position: 2)
    conv = conversation
    customer_says(conv)
    expect(clock(conv).policy_id).to eq(standard.id)

    standard.update!(first_response_min: 5)
    expect(target(conv, 'first_response').due_at).to eq(monday + 30.minutes)

    travel 8.minutes
    conv.update!(team: sales.chatwoot_team)
    expect(clock(conv).policy_id).to eq(for_sales.id)
    expect(target(conv, 'first_response').due_at).to eq(monday + 45.minutes)

    conv.update!(priority: :urgent)
    expect(clock(conv).policy_id).to eq(urgent.id)
    expect(target(conv, 'first_response').due_at).to eq(monday + 10.minutes)
  end

  it 'matches the first policy in list order by channel and contact tag' do
    account.labels.create!(title: 'gold', color: '#000000')
    policy(name: 'Other channel', inbox_ids: [channel.inbox_id + 999], position: 0)
    gold = policy(name: 'Gold', contact_tags: ['gold'], position: 1)
    policy(name: 'Rest', position: 2)
    conv = conversation
    conv.contact.update!(label_list: ['gold'])
    customer_says(conv)

    expect(clock(conv).policy_id).to eq(gold.id)
  end

  it 'settles on resolve, and a reopened conversation gets a new resolution clock' do
    policy
    conv = conversation(assignee: agent)
    customer_says(conv)
    travel 10.minutes
    conv.update!(status: :resolved)

    expect(target(conv, 'resolution')).to have_attributes(state: 'met', user_id: agent.id)
    # Never answered, and not yet late: not counted either way.
    expect(target(conv, 'first_response').state).to eq('cancelled')
    expect(clock(conv)).to have_attributes(due_at: nil, kind: nil)

    travel 1.day
    customer_says(conv, 'Again')

    expect(conv.reload).to be_open
    expect(target(conv, 'resolution')).to have_attributes(state: 'running', cycle: 2, due_at: Time.current + 4.hours)
    expect(target(conv, 'first_response')).to have_attributes(state: 'running', due_at: Time.current + 30.minutes)
    expect(Omni::SlaTarget.where(conversation_id: conv.id, kind: 'resolution').count).to eq(2)
  end

  it 'drops the clocks when the switch is turned Off' do
    policy
    conv = conversation
    customer_says(conv)
    described_class.stop_all!(account.id)

    expect(clock(conv)).to be_nil
    expect(Omni::SlaTarget.open.count).to eq(0)
  end

  describe 'the sweep' do
    let!(:supervisor) { person('Sara', 'supervisor') }
    let!(:support) do
      workgroup('Support').tap do |w|
        Omni::WorkgroupMember.create!(workgroup: w, user: supervisor)
        TeamMember.create!(team: w.chatwoot_team, user: agent) # or Chatwoot drops the assignee
      end
    end

    def told(level)
      enqueued_jobs.select { |j| j['job_class'] == 'ActionCableBroadcastJob' }
                   .map { |j| ActiveJob::Arguments.deserialize(j['arguments']) }
                   .select { |_, event, data| event == 'omni.sla.changed' && data[:notify] && data[:level] == level }
                   .flat_map(&:first)
    end

    def sweep
      perform_enqueued_jobs(only: Omni::SlaNoticeJob) { Omni::Sla::Sweep.run }
    end

    it 'warns once before and tells once when late, the assignee and the workgroup supervisors' do
      policy(resolution_min: nil)
      conv = conversation(assignee: agent, team: support.chatwoot_team)
      customer_says(conv)

      sweep
      expect(told('warning')).to eq([])

      expect(target(conv, 'first_response').workgroup_id).to eq(support.id)
      expect(Omni::WorkgroupMember.where(workgroup_id: support.id).pluck(:user_id)).to eq([supervisor.id])
      expect(Omni::WorkspaceMembership.find_by(account_id: account.id, user_id: supervisor.id).role).to eq('supervisor')

      travel 16.minutes
      sweep
      sweep
      expect(told('warning')).to contain_exactly(agent.pubsub_token, supervisor.pubsub_token)

      travel 20.minutes
      sweep
      sweep
      expect(told('late')).to contain_exactly(agent.pubsub_token, supervisor.pubsub_token)
      expect(target(conv, 'first_response')).to have_attributes(breached_at: monday + 30.minutes, user_id: agent.id)
    end

    it 'marks more late clocks than one batch holds in one run' do
      stub_const('Omni::Sla::Sweep::BATCH', 2)
      policy(resolution_min: nil)
      5.times { customer_says(conversation) }
      travel 31.minutes

      Omni::Sla::Sweep.run

      expect(Omni::SlaTarget.where.not(breached_at: nil).count).to eq(5)
    end

    it 'follows the policy switches' do
      policy(resolution_min: nil, notify_warning: false, notify_breach: false)
      conv = conversation(assignee: agent)
      customer_says(conv)
      travel 40.minutes
      sweep

      expect(told('late')).to eq([])
      expect(target(conv, 'first_response').breached_at).to be_present
    end
  end
end
