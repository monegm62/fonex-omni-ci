# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 11 P11.3: a row stored before Omni hours (NULL) keeps the inbox answer; a stored
# flag wins over it.
RSpec.describe Omni::Reports::OperationalWindow do
  let(:host_class) do
    Class.new do
      include Omni::Reports::OperationalWindow

      def initialize(scope)
        @scope = scope
      end

      public :inboxes_join_sql, :operational_sql
    end
  end

  it 'answers a NULL row as before and a false row with false' do
    account = Account.create!(name: 'Acme Operational')
    config = Omni::ChannelProvisioner.new(account: account).create!(kind: 'webchat', attrs: { name: 'Op Web', tag: 'op_web' })
    host = host_class.new(Struct.new(:account).new(account))
    row = ->(tag, flag) { "('#{tag}', TRUE, #{flag}::boolean, 1, 600, #{config.inbox_id.to_i}, #{account.id.to_i})" }

    answers = ActiveRecord::Base.connection.select_rows(<<~SQL.squish).to_h
      SELECT b.tag, #{host.operational_sql}
      FROM (VALUES #{row.call('old', 'NULL')}, #{row.call('shut', 'FALSE')})
        AS b(tag, is_routed, operational_at_enqueue, enqueued_local_dow, enqueued_local_minute, inbox_id, account_id)
      #{host.inboxes_join_sql}
    SQL

    expect(answers).to eq('old' => true, 'shut' => false)
  end
end
