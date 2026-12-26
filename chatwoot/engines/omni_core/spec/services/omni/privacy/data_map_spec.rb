# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# A new table must say what an export holds of it and what an erase does with it, before it can be merged:
# add it to config/privacy/data_map.json and to docs/privacy-data-map.md, and to the steps when it holds
# personal data.
RSpec.describe 'The privacy data map' do
  let(:map) { JSON.parse(Omni::Engine.root.join('config/privacy/data_map.json').read) }
  let(:tables) do
    ActiveRecord::Base.connection.select_values(<<~SQL.squish)
      SELECT table_schema || '.' || table_name FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_schema IN ('omni', 'public')
    SQL
  end

  it 'names every table of omni-core, and no table that is not there' do
    own = tables - %w[public.schema_migrations public.ar_internal_metadata]
    named = map.keys.grep(/\A(omni|public)\./)

    expect(own - named).to be_empty, "Not in config/privacy/data_map.json: #{(own - named).join(', ')}"
    expect(named - own).to be_empty, "In the map, but not in the database: #{(named - own).join(', ')}"
  end

  it 'says for each table what happens to a contact and to a staff user, and why' do
    expect(map.values.flat_map { |row| row.values_at('contact', 'user') }.uniq).to match_array(%w[erased pseudonymised kept none])
    expect(map.values.flat_map { |row| row['exported'] }.uniq).to match_array(%w[contact user])
    expect(map.select { |_, row| row['note'].blank? }).to be_empty
  end

  # The upload to CI leaves the documents out.
  it 'has the same tables in the document a lawyer reads' do
    document = Rails.root.join('../docs/privacy-data-map.md')
    skip 'docs/ is not here' unless document.exist?

    expect(map.keys.reject { |name| document.read.include?("`#{name}`") }).to be_empty
  end
end
