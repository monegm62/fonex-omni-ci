# frozen_string_literal: true

require 'tempfile'
require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignCsvParser do
  let(:fixtures_dir) { File.expand_path('../../fixtures/files', __dir__) }

  def parse_fixture(name, original_filename: name)
    path = File.join(fixtures_dir, name)
    rows = []
    meta = described_class.stream(path: path, original_filename: original_filename) { |row| rows << row }
    [meta, rows]
  end

  def with_temp_csv(content, filename: 'valid.csv')
    Tempfile.create(['camp', File.extname(filename)], binmode: true) do |file|
      file.write(content)
      file.flush
      yield file.path, filename
    end
  end

  it 'streams UTF-8 with BOM, Windows-1256 Arabic, and semicolon-delimited quoted CSVs' do
    meta, rows = parse_fixture('campaign_utf8_bom.csv')
    expect(meta[:columns]).to eq(%w[phone name order_id])
    expect(rows.size).to eq(2)
    expect(rows.first).to eq(['+201200000001', 'Ahmed Demo', 'ORD-1'])
    expect(rows.second[1]).to eq('سارة تجريبي')

    cp_meta, cp_rows = parse_fixture('campaign_windows1256.csv')
    expect(cp_meta[:columns]).to eq(%w[phone name])
    expect(cp_rows.map(&:last)).to eq(%w[أحمد منى])

    semi_meta, semi_rows = parse_fixture('campaign_semicolon.csv')
    expect(semi_meta[:columns]).to eq(%w[phone name note])
    expect(semi_rows.first).to eq(['+201200000005', 'Omar; Demo', 'Cairo, EG'])
  end

  def stream_rows(path, original_filename)
    rows = []
    described_class.stream(path: path, original_filename: original_filename) { |row| rows << row }
    rows
  end

  it 'rejects a file without a header row instead of dropping its first number' do
    ['+201200000001', '0120 000 0001', '٠١٢٠٠٠٠٠٠٠١'].each do |first_cell|
      with_temp_csv("#{first_cell},A\n+201200000002,B\n") do |path, name|
        expect { stream_rows(path, name) }
          .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('missing_phone_column') }
      end
    end
  end

  it 'rejects non-csv extensions, long filenames before special chars, and special chars/spaces' do
    with_temp_csv("phone,name\n+201200000001,A\n", filename: 'list.txt') do |path, name|
      expect { stream_rows(path, name) }
        .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('only_csv') }
    end

    # 41 characters WITH spaces -> 40-char limit must win over special chars.
    long_with_space = "#{'a' * 20} #{'b' * 16}.csv"
    expect(long_with_space.length).to eq(41)
    with_temp_csv("phone,name\n+201200000001,A\n", filename: long_with_space) do |path, name|
      expect { stream_rows(path, name) }
        .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('file_name_too_long') }
    end

    ['my list.csv', 'list!@#.csv', 'bad$name.csv'].each do |bad_name|
      with_temp_csv("phone,name\n+201200000001,A\n", filename: bad_name) do |path, name|
        expect { stream_rows(path, name) }
          .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('file_name_special_chars') }
      end
    end

    # Arabic letters, digits, -, _, . are allowed.
    with_temp_csv("phone,name\n+201200000001,A\n", filename: 'حملة_يناير-2026.v1.csv') do |path, name|
      expect { stream_rows(path, name) }.not_to raise_error
    end
  end

  it 'rejects RTF files, empty files, missing phone column, and files exceeding row or size limits' do
    expect { parse_fixture('campaign_fake_rtf.csv') }
      .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('not_plain_csv') }

    with_temp_csv('') do |path, name|
      expect { stream_rows(path, name) }
        .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('empty_file') }
    end

    with_temp_csv("phone,name\n") do |path, name|
      expect { stream_rows(path, name) }
        .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('empty_file') }
    end

    with_temp_csv("email,name\na@demo.local,Alice\n") do |path, name|
      expect { stream_rows(path, name) }
        .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('missing_phone_column') }
    end

    stub_const('Omni::CampaignCsvParser::MAX_ROWS', 2)
    with_temp_csv("phone,name\n+201200000001,A\n+201200000002,B\n+201200000003,C\n") do |path, name|
      expect { stream_rows(path, name) }
        .to raise_error(Omni::CampaignCsvParser::Error) { |e| expect(e.error_key).to eq('too_many_rows') }
    end
  end
end

RSpec.describe Omni::CampaignPhoneNormalizer do
  it 'converts Arabic and Persian digits and applies workspace default country' do
    expect(described_class.normalize('٠١٢٠٠٠٠٠٠٠١', default_country: 'EG')).to eq('+201200000001')
    expect(described_class.normalize('۰۱۲۰۰۰۰۰۰۰۲', default_country: 'EG')).to eq('+201200000002')
    expect(described_class.normalize('0020 120-000-0003', default_country: 'EG')).to eq('+201200000003')
    expect(described_class.normalize('201200000004', default_country: 'EG')).to eq('+201200000004')
    expect(described_class.normalize('not-a-phone', default_country: 'EG')).to be_nil
    expect(described_class.normalize('1234', default_country: 'EG')).to be_nil
  end
end

RSpec.describe Omni::CampaignParamValidator do
  it 'enforces Meta body and header text parameter rules' do
    expect(described_class.valid_body_values?(['Ahmed', 'Order 123', 'four    spaces'])).to be(true)
    expect(described_class.valid_body_values?(["line1\nline2"])).to be(false)
    expect(described_class.valid_body_values?(["tab\there"])).to be(false)
    expect(described_class.valid_body_values?(['five     spaces'])).to be(false)
    expect(described_class.valid_header_text?('a' * 60)).to be(true)
    expect(described_class.valid_header_text?('a' * 61)).to be(false)
  end
end
