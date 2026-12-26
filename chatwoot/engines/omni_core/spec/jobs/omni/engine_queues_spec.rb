# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A queue that Sidekiq does not list is never worked, so its jobs never run.
RSpec.describe 'Omni job queues' do
  def queues_in(path)
    config = YAML.safe_load(ERB.new(path.read).result, permitted_classes: [Symbol], aliases: true)
    capsules = (config[:capsules] || {}).values.flat_map { |capsule| capsule[:queues] }
    (config[:queues] + capsules).map { |queue, _share| queue.to_s }
  end

  let(:listed) { queues_in(Rails.root.join('config/sidekiq.yml')) }

  it 'gives every queue to exactly one of the three workers of a server' do
    workers = %w[messages ai background].flat_map { |name| queues_in(Omni::Engine.root.join("config/sidekiq/#{name}.yml")) }

    expect(workers).to match_array(listed)
  end

  it "keeps customers' messages ahead of exports, campaigns and AI replies" do
    expect(Webhooks::WhatsappEventsJob.new.queue_name).to eq('omni_inbound')
    expect(Webhooks::TwilioEventsJob.new.queue_name).to eq('omni_inbound')
    expect(listed.index('omni_inbound')).to be < %w[medium default omni_ai campaigns low].map { |queue| listed.index(queue) }.min
  end

  it 'reads campaign reports after everything a person waits for, and before what sends more of them' do
    messages = queues_in(Omni::Engine.root.join('config/sidekiq/messages.yml'))

    expect(messages.last).to eq('omni_reports')
    expect(listed.index('omni_reports')).to be_between(listed.index('default'), listed.index('campaigns'))
  end

  it 'gives webhooks and mails threads of their own, in one worker only' do
    capsules = %w[messages ai background].index_with do |name|
      YAML.safe_load(ERB.new(Omni::Engine.root.join("config/sidekiq/#{name}.yml").read).result, permitted_classes: [Symbol])[:capsules]
    end

    expect(capsules.compact.transform_values(&:keys)).to eq('background' => %w[omni_webhooks omni_mail])
    expect(ActionMailer::Base.deliver_later_queue_name.to_s).to eq('mailers')
  end

  it 'lists every queue the engine uses in config/sidekiq.yml' do
    declared = Dir[Omni::Engine.root.join('app/jobs/**/*.rb')].flat_map { |file| File.read(file).scan(/queue_as :(\w+)/).flatten }
    scheduled = Omni::CronSchedule.schedule_hash.values.pluck('queue')

    expect((declared + scheduled).uniq - listed).to be_empty
    expect(listed.index('campaigns')).to be > listed.index('monitors_live')
  end
end
