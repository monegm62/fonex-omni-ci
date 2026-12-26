# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::ArabicNormalizer do
  it 'normalizes diacritics, tatweel, alef, teh marbuta, yeh, hamza, and leading al-' do
    expect(described_class.normalize('  إيقاف  ')).to eq('ايقاف')
    expect(described_class.normalize('الإِيقَاف')).to eq('ايقاف')
    expect(described_class.normalize('الْغَاء')).to eq(described_class.normalize('إلغاء'))
    expect(described_class.normalize('  STOP  ')).to eq('stop')
    expect(described_class.normalize('stop the order please')).to eq('stop the order please')
  end

  it 'matches stop keywords with the article, punctuation or emoji around them, never inside a sentence' do
    expect(described_class.keyword('الإلغاء')).to eq(described_class.keyword('إلغاء'))
    expect(described_class.keyword('إلغاء!')).to eq(described_class.keyword('إلغاء'))
    expect(described_class.keyword('🛑 STOP. ✋️')).to eq(described_class.keyword('stop'))
    expect(described_class.keyword('stop, please')).not_to eq(described_class.keyword('stop'))
    expect(described_class.keyword('!!!')).to eq('')
    expect(described_class.keyword('🛑')).to eq('🛑')
    expect(described_class.keyword(' 🛑️! ')).to eq('🛑')
  end

  # The examples that omni-ai and omni-flows read too. One with its own "database" value names a difference
  # that is on purpose.
  JSON.parse(Omni::Engine.root.join('../../../dev/shared-tests/customer-words.json').read)['arabic_cleaning'].each do |example|
    it "reads #{example['text']} as the other services do, in Ruby and in the database" do
      expected = example['clean'] || example['database']
      sql = ActiveRecord::Base.sanitize_sql_array(['SELECT analytics.normalize_arabic_text(?)', example['text']])

      expect([described_class.normalize(example['text']), ActiveRecord::Base.connection.select_value(sql)]).to eq([expected, expected])
    end
  end

  it 'matches PostgreSQL analytics.normalize_arabic_text, the leading article included' do
    %w[إيقاف فَاتُورَةٌ على STOP الإيقاف إلغاء].each do |sample|
      sql = ActiveRecord::Base.sanitize_sql_array(['SELECT analytics.normalize_arabic_text(?) AS norm', sample])
      expect(described_class.normalize(sample)).to eq(ActiveRecord::Base.connection.select_value(sql)), "mismatch for #{sample.inspect}"
    end

    expect(described_class.normalize('الإيقاف')).to eq('ايقاف')
    expect(described_class.normalize('إلغاء')).to eq('غاء')
  end
end
