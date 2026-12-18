# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Round 9: the refresher must clear the marks it handled; marked_at has microseconds.
RSpec.describe Omni::Reports::MetricsRefresher do
  let(:workspace) { Account.create!(name: 'Refresher Workspace') }
  let(:inbox) do
    Inbox.create!(account: workspace, name: 'Refresher Inbox',
                  channel: Channel::Api.create!(account: workspace))
  end
  let(:contact) { Contact.create!(account: workspace, name: 'Refresher Contact') }

  def dirty_count
    ActiveRecord::Base.connection.select_value(
      "SELECT COUNT(*) FROM omni.report_metrics_dirty WHERE account_id = #{workspace.id.to_i}"
    ).to_i
  end

  it 'stores every marked conversation and clears its mark in one batch' do
    inbox_contact = ContactInbox.create!(contact: contact, inbox: inbox, source_id: 'refresher-1')
    conversation = Conversation.create!(account: workspace, inbox: inbox, contact: contact,
                                        contact_inbox: inbox_contact)
    expect(dirty_count).to eq(1)

    handled = described_class.new(account_id: workspace.id).refresh_batch!
    expect(handled).to eq(1)
    expect(dirty_count).to eq(0)
    stored = ActiveRecord::Base.connection.select_value(
      "SELECT COUNT(*) FROM omni.conversation_report_metrics WHERE id = #{conversation.id.to_i}"
    ).to_i
    expect(stored).to eq(1)

    conversation.update!(status: :resolved)
    expect(dirty_count).to eq(1)
    expect(described_class.drain!(account_id: workspace.id)).to eq(1)
    expect(dirty_count).to eq(0)
  end

  it 'rebuild! writes every conversation without touching the marks' do
    inbox_contact = ContactInbox.create!(contact: contact, inbox: inbox, source_id: 'refresher-2')
    conversations = Array.new(3) do
      Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: inbox_contact)
    end
    marks_before = dirty_count

    described_class.rebuild!(account_id: workspace.id)

    stored = ActiveRecord::Base.connection.select_values(
      "SELECT id FROM omni.conversation_report_metrics WHERE account_id = #{workspace.id.to_i} ORDER BY id"
    ).map(&:to_i)
    expect(stored).to eq(conversations.map(&:id).sort)
    expect(dirty_count).to eq(marks_before)
  end
end
