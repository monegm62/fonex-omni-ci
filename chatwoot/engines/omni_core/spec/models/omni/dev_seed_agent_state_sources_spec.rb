# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# dev/seed/seed_dev.rb seeds Realtime Monitor presence through Omni::AgentStateService. A `source:`
# outside Omni::AgentStateLog::SOURCES made the whole seed crash at that step (the demo deployment
# found `source: 'system'`), so every literal source the dev seed passes must be an allowed one and
# must actually write a state log.
RSpec.describe 'dev seed agent state sources' do
  seed_dir = Omni::Engine.root.join('../../../dev/seed')
  seed_sources = Dir[seed_dir.join('*.rb').to_s].flat_map do |path|
    File.read(path).scan(/\bsource:\s*['"]([^'"]+)['"]/).flatten
  end.uniq

  it 'finds the seed and the sources it passes' do
    expect(seed_sources).not_to be_empty
  end

  it 'passes only sources that Omni::AgentStateLog allows' do
    expect(seed_sources - Omni::AgentStateLog::SOURCES).to eq([])
  end

  it 'writes a state log for each source the seed uses' do
    workspace = Account.create!(name: 'Acme Seed Sources Spec')
    user = User.create!(email: "seed.sources.#{SecureRandom.hex(4)}@demo.local", name: 'Seed Agent',
                        display_name: 'Seed Agent', password: "TestPass1!#{SecureRandom.hex(6)}",
                        confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    Omni::WorkspaceMembership.create!(account: workspace, user: user, role: 'agent')
    service = Omni::AgentStateService.new(account: workspace)

    seed_sources.each do |source|
      expect { service.transition!(user: user, state: 'offline', source: source) }
        .to change(Omni::AgentStateLog.where(account_id: workspace.id, source: source), :count).by(1)
    end
  end
end
