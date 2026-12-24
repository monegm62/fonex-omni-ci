# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Review of the phase fixes: changing an inbox's timezone must re-mark only the
# stored rows whose local enqueue weekday/minute depends on it (the rows with an
# enqueue time). Marking the inbox's whole conversation history in one trigger
# statement could exceed the 14 s statement_timeout on a mature inbox.
RSpec.describe 'Inbox timezone change marks report metrics dirty' do
  let(:conn) { ActiveRecord::Base.connection }
  let(:workspace) { Account.create!(name: 'Timezone Dirty Workspace') }
  let(:inbox) do
    Inbox.create!(account: workspace, name: 'Timezone Dirty Inbox',
                  channel: Channel::Api.create!(account: workspace), timezone: 'UTC')
  end
  let(:contact) { Contact.create!(account: workspace, name: 'Timezone Dirty Contact') }

  def create_conversation(source_id)
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: source_id)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
  end

  def marked_ids
    conn.select_values(
      "SELECT conversation_id FROM omni.report_metrics_dirty WHERE account_id = #{workspace.id.to_i}"
    ).map(&:to_i).sort
  end

  def clear_marks
    conn.execute("DELETE FROM omni.report_metrics_dirty WHERE account_id = #{workspace.id.to_i}")
  end

  it 'marks only the stored rows that have an enqueue time' do
    enqueued = create_conversation('tz-dirty-enqueued')
    never_enqueued = create_conversation('tz-dirty-never-enqueued')
    Omni::Reports::MetricsRefresher.drain!(account_id: workspace.id)
    conn.execute(<<~SQL.squish)
      UPDATE omni.conversation_report_metrics SET latest_enqueued_at = '2026-12-01 09:30:00'
      WHERE id = #{enqueued.id.to_i}
    SQL
    not_stored = create_conversation('tz-dirty-not-stored')
    clear_marks

    inbox.update!(timezone: 'Africa/Cairo')

    expect(marked_ids).to eq([enqueued.id])
    expect(marked_ids).not_to include(never_enqueued.id, not_stored.id)
  end
end
