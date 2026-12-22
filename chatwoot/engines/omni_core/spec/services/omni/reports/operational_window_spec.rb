# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Review of phases 4-6 (H2) and CI run 50332049286: "operational" is computed
# from the stored local weekday/minute of the enqueue time, with no timezone
# conversion and no per-row subquery at read time. The results are covered by
# the working-hours request specs (reports_phase6_spec.rb, reports_r8_spec.rb)
# and the stored values by conversation_metrics_parity_spec.rb; this pins the
# shape of the SQL so the per-row conversion does not come back.
RSpec.describe Omni::Reports::OperationalWindow do
  let(:host_class) do
    Class.new do
      include Omni::Reports::OperationalWindow
      include Omni::Reports::BreakdownRows

      def initialize(scope)
        @scope = scope
      end

      public :inboxes_join_sql, :operational_sql, :aggregate_columns_sql
    end
  end
  let(:host) { host_class.new(Struct.new(:account).new(Struct.new(:id).new(42))) }

  it 'compares the stored local enqueue minute with the working hours, without converting at read time' do
    expect(host.operational_sql).to include('b.enqueued_local_minute BETWEEN i.wh_open[(b.enqueued_local_dow + 1)]')
    [host.operational_sql, host.inboxes_join_sql, host.aggregate_columns_sql].each do |sql|
      expect(sql).not_to include('AT TIME ZONE')
      expect(sql).not_to include('LATERAL')
    end
  end
end
