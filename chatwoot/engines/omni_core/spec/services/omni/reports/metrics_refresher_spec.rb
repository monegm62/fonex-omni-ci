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

  # Review of phases 4-6, Must fix 4: an application transaction that holds the
  # mark of a conversation (the triggers upsert it) must never make the
  # refresher wait, so the two can never deadlock. The locked mark is skipped
  # and stays for the next run. Needs committed rows seen by two connections,
  # hence no transactional fixture; the rows use an account id no test creates.
  context 'when another transaction holds a mark' do
    self.use_transactional_tests = false

    let(:account_id) { 2_000_000_000 }
    let(:conn) { ActiveRecord::Base.connection }

    def marks_left
      conn.select_values("SELECT conversation_id FROM omni.report_metrics_dirty WHERE account_id = #{account_id}")
          .map(&:to_i).sort
    end

    after do
      conn.execute("DELETE FROM omni.report_metrics_dirty WHERE account_id = #{account_id}")
    end

    it 'skips the locked mark instead of waiting for it and clears the others' do
      conn.execute(<<~SQL.squish)
        INSERT INTO omni.report_metrics_dirty (conversation_id, account_id)
        VALUES (-901, #{account_id}), (-902, #{account_id}), (-903, #{account_id})
      SQL
      locked = Queue.new
      release = Queue.new
      holder = Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do |other|
          other.transaction do
            other.execute('SELECT 1 FROM omni.report_metrics_dirty WHERE conversation_id = -902 FOR UPDATE')
            locked << true
            release.pop
          end
        end
      end
      locked.pop

      begin
        conn.execute("SET lock_timeout = '2s'")
        handled = described_class.new(account_id: account_id).refresh_batch!
      ensure
        conn.execute('RESET lock_timeout')
        release << true
        holder.join
      end

      expect(handled).to eq(3)
      expect(marks_left).to eq([-902])
    end
  end
end
