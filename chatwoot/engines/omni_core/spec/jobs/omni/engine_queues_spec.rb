# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A queue that Sidekiq does not list is never worked, so its jobs never run.
RSpec.describe 'Omni job queues' do
  it 'lists every queue the engine uses in config/sidekiq.yml' do
    yaml = ERB.new(Rails.root.join('config/sidekiq.yml').read).result
    listed = YAML.safe_load(yaml, permitted_classes: [Symbol], aliases: true)[:queues].map(&:to_s)
    declared = Dir[Omni::Engine.root.join('app/jobs/**/*.rb')].flat_map { |file| File.read(file).scan(/queue_as :(\w+)/).flatten }
    scheduled = Omni::CronSchedule.schedule_hash.values.pluck('queue')

    expect((declared + scheduled).uniq - listed).to be_empty
    expect(listed.index('campaigns')).to be > listed.index('monitors_live')
  end
end
