# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../../db/migrate/20270101000001_add_removed_at_to_omni_workspace_memberships'

# Rolling back removed_at must not turn removed members back into active ones.
RSpec.describe AddRemovedAtToOmniWorkspaceMemberships do
  # Fails without the DELETE in #down. The column drops are stubbed; only the data step runs.
  it 'deletes removed memberships before dropping the column' do
    account = Account.create!(name: 'Acme Rollback Demo')
    active, removed = [nil, Time.current].map do |removed_at|
      Omni::WorkspaceMembership.create!(account: account, user: create(:user), role: 'agent', removed_at: removed_at)
    end
    migration = described_class.new
    # A migration answers these through method_missing, which a verified double refuses.
    without_partial_double_verification do
      %i[remove_index remove_column].each { |step| allow(migration).to receive(step) }
    end

    migration.suppress_messages { migration.down }

    expect(Omni::WorkspaceMembership.where(id: [active.id, removed.id]).pluck(:id)).to eq([active.id])
  end
end
