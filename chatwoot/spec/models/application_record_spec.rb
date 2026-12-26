require 'rails_helper'

RSpec.describe ApplicationRecord do
  # The omni_core engine loads some models before the translations are there. A message looked up in the
  # class body then stays "Translation missing: ..." for good, and that is what the user reads.
  it 'has a text for every validation message' do
    Rails.autoloaders.main.eager_load_dir(Rails.root.join('app/models').to_s)

    untranslated = described_class.descendants.flat_map do |model|
      model.validators.filter_map do |validator|
        "#{model.name}: #{validator.options[:message]}" if validator.options[:message].to_s.match?(/translation missing/i)
      end
    end

    expect(untranslated).to be_empty
  end

  it 'says it in the language of the reader' do
    I18n.with_locale(:ar) do
      expect(Team.new.tap(&:valid?).errors[:name]).to eq([I18n.t('errors.validations.presence', locale: :ar)])
      expect(Label.new.tap(&:valid?).errors[:title]).to include(I18n.t('errors.validations.presence', locale: :ar))
      expect(Company.new(domain: 'no domain').tap(&:valid?).errors[:domain]).to eq([I18n.t('errors.companies.domain.invalid', locale: :ar)])
    end
  end
end
