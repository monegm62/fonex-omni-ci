# frozen_string_literal: true

require_relative '../../public_api_helper'

# Real threads on their own connections: two calls with one Idempotency-Key at the same moment.
RSpec.describe Omni::PublicApi::Idempotency, :public_api do
  self.use_transactional_tests = false

  let!(:account) { workspace_with_api('Acme Same Moment') }
  let!(:api_key) { Omni::ApiKey.issue!(account: account, user: key_maker, name: 'Race', permissions: ['contacts:write']).first }

  after do
    Contact.where(account_id: account.id).delete_all
    Omni::ApiKey.where(account_id: account.id).delete_all
    Omni::WorkspaceSetting.where(account_id: account.id).delete_all
    account.delete
    key_maker.destroy!
  end

  it 'stores one record, and both calls get it' do
    barrier = Concurrent::CyclicBarrier.new(2)
    outcomes = Concurrent::Array.new
    Array.new(2) do
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          barrier.wait(5)
          outcomes << described_class.new(api_key: api_key, token: 'one-order', fingerprint: 'same').run(201) do
            sleep 0.3 # the other call arrives while this one is at work
            Contact.create!(account: account, name: 'Once')
          end
        end
      end
    end.each(&:join)

    expect(Contact.where(account_id: account.id).count).to eq(1)
    expect(outcomes.map { |record, status, _| [record.id, status] }.uniq.size).to eq(1)
    expect(outcomes.map(&:last)).to contain_exactly(true, false)
  end
end
