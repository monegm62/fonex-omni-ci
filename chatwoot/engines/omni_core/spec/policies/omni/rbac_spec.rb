# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::Rbac do
  it 'enforces role hierarchy correctly' do
    expect(described_class.at_least?('admin', 'admin')).to be(true)
    expect(described_class.at_least?('admin', 'supervisor')).to be(true)
    expect(described_class.at_least?('supervisor', 'agent')).to be(true)
    expect(described_class.at_least?('supervisor', 'admin')).to be(false)
    expect(described_class.at_least?('agent', 'supervisor')).to be(false)
  end

  it 'returns expected module permissions per role' do
    expect(described_class.permissions_for('agent')[:supervisor_hub]).to be(false)
    expect(described_class.permissions_for('supervisor')[:supervisor_hub]).to be(true)
    expect(described_class.permissions_for('supervisor')[:setup]).to be(false)
    expect(described_class.permissions_for('admin')[:setup]).to be(true)
    expect(described_class.permissions_for('admin')[:view_audit_logs]).to be(true)
  end
end
