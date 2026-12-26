# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review 2026-12-26, B24: a ticket system answers every mail, and so did our AI Agent.
RSpec.describe 'Automatic e-mails and the AI Agent', type: :model do
  let!(:workspace) { Account.create!(name: 'Acme Auto Mail') }
  let!(:inbox) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'email', attrs: { name: 'Desk Mail', tag: 'auto_mail', email: 'desk@acme.demo.local' }
    ).inbox
  end
  let!(:support) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Support', priority: 3, member_ids: [], inbox_ids: [inbox.id] })
  end
  let(:bot) { Omni::AiAgentBot.bot_for!(account: workspace, ai_agent_id: 5, name: 'AI Agent: Sales') }

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: 'auto-mail-spec-secret', OMNI_AI_ENABLED: 'true', OMNI_AI_URL: 'http://omni-ai.test',
                      SMTP_ADDRESS: 'smtp.test') { example.run }
  end

  before do
    stub_request(:get, "http://omni-ai.test/v1/runtime/inboxes/#{inbox.id}/agent")
      .to_return(status: 200, headers: { 'Content-Type' => 'application/json' },
                 body: { agent_id: 5, agent_name: 'Sales', routing_percentage: 100, is_active: true }.to_json)
  end

  def conversation!
    contact = Contact.create!(account: workspace, name: 'Ticket Machine', email: "machine.#{SecureRandom.hex(3)}@example.test")
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: contact.email)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
  end

  def mail!(conversation, auto_reply:)
    conversation.messages.create!(account: workspace, inbox: inbox, sender: conversation.contact, message_type: :incoming,
                                  content_type: :incoming_email, content: 'We received your mail',
                                  content_attributes: { email: { auto_reply: auto_reply } })
  end

  def entry(conversation)
    Omni::QueueEntry.active.find_by(conversation_id: conversation.id)
  end

  it 'gives a new conversation that starts with one to people, not to the AI Agent' do
    conversation = conversation!
    expect(entry(conversation)).to be_nil

    expect { mail!(conversation, auto_reply: true) }.not_to have_enqueued_job(Omni::AiReplyJob)
    expect(entry(conversation)).to have_attributes(status: 'queued', workgroup_id: support.id)
  end

  it 'takes the conversation from the AI Agent when its mail is answered by a machine' do
    conversation = conversation!
    conversation.update!(ai_assignee: bot)

    expect { mail!(conversation, auto_reply: true) }.not_to have_enqueued_job(Omni::AiReplyJob)
    expect(conversation.reload.assignee_agent_bot_id).to be_nil
    expect(entry(conversation)).to be_present
  end

  it 'leaves one note when no routing rule can take it' do
    Omni::RoutingRule.where(account: workspace).delete_all
    conversation = conversation!

    2.times { mail!(conversation, auto_reply: true) }
    expect(entry(conversation)).to be_nil
    expect(conversation.messages.where(private: true).pluck(:content)).to eq([Omni::AiReplyRunner::FAILURE_REASON])
  end

  it 'leaves a mail that a person wrote to the AI Agent' do
    conversation = conversation!
    expect { mail!(conversation, auto_reply: false) }.to have_enqueued_job(Omni::AiReplyJob).with(workspace.id, conversation.id)
    expect(entry(conversation)).to be_nil
  end

  it "marks the AI Agent's own mails as automatic, and not a person's" do
    conversation = conversation!
    person = User.create!(email: 'auto.mail.agent@demo.local', name: 'Sam', password: "TestPass1!#{SecureRandom.hex(4)}",
                          confirmed_at: Time.current)
    mail_of = lambda do |sender|
      message = conversation.messages.create!(account: workspace, inbox: inbox, sender: sender, message_type: :outgoing, content: 'Hello')
      ConversationReplyMailer.with(account: workspace).email_reply(message).message
    end

    expect(mail_of.call(bot)['Auto-Submitted'].value).to eq('auto-replied')
    expect(mail_of.call(person)['Auto-Submitted']).to be_nil
  end
end
