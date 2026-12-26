FactoryBot.define do
  factory :installation_config do
    # The default settings are already in the database, as on a server: a spec sets its own value on them.
    initialize_with { InstallationConfig.find_or_initialize_by(name: name) }

    name { 'xyc' }
    value { 1.5 }
    locked { true }
  end
end
