# frozen_string_literal: true

require_relative '../omni_spec_helper'

# Review 2026-12-26, B4 and B10: a Chatwoot class or method that is gone must stop the start, not switch parts off.
RSpec.describe Omni::Patch do
  let(:chatwoot_class) do
    Class.new do
      def public_one = 'theirs'

      private

      def private_one = 'theirs'
    end
  end

  it 'replaces methods that exist, once' do
    ours = Module.new do
      def public_one = "ours, #{super}"
      def omni_new_one = private_one

      private

      def private_one = "ours, #{super}"
    end
    2.times { described_class.prepend!(chatwoot_class, ours) }

    expect(chatwoot_class.new.public_one).to eq('ours, theirs')
    expect(chatwoot_class.new.omni_new_one).to eq('ours, theirs')
  end

  it 'refuses a method that Chatwoot renamed, and names it' do
    ours = Module.new { def renamed_one = "ours, #{super}" }
    expect { described_class.prepend!(chatwoot_class, ours) }.to raise_error(described_class::Missing, /renamed_one/)
    expect(chatwoot_class.ancestors).not_to include(ours)
  end

  # Only what our engine does at the start: all of it would subscribe Chatwoot's listeners a second time.
  def start_the_engine
    blocks = Rails.application.config.to_prepare_blocks.select { |block| block.source_location.first.end_with?('omni_core/engine.rb') }
    expect(blocks.size).to be > 5
    blocks.each(&:call)
  end

  it 'stops the start when a Chatwoot class is gone' do
    hide_const('HookJob')
    expect { start_the_engine }.to raise_error(NameError, /HookJob/)
  end

  it 'can be run again, as every code reload does' do
    expect { start_the_engine }.not_to(change { Message.ancestors })
  end
end
