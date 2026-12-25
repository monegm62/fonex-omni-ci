# frozen_string_literal: true

require 'rexml/document'
require 'zlib'
require_relative '../../omni_spec_helper'

RSpec.describe Omni::SimpleXlsxWriter do
  # Test-only minimal stored-ZIP verifier (validates Local Headers, Central Directory, EOCD, and Zlib.crc32 — 🟠 4).
  def verify_and_extract_zip(binary)
    entries, cd_start = parse_local_entries(binary)
    cd_count, eocd_pos = verify_central_directory(binary, cd_start, entries)
    verify_eocd(binary, eocd_pos, cd_start, entries.size, cd_count)
    entries
  end

  def parse_local_entries(binary)
    entries = {}
    pos = 0
    while binary.byteslice(pos, 4) == "PK\x03\x04".b
      entry, pos = read_local_entry(binary, pos)
      entries[entry[:name]] = entry
    end
    [entries, pos]
  end

  def read_local_entry(binary, pos)
    hdr = binary.byteslice(pos, 30).unpack('VvvvvvVVVvv')
    expect(hdr[3]).to eq(0)
    expect(hdr[7]).to eq(hdr[8])
    name = binary.byteslice(pos + 30, hdr[9]).force_encoding('UTF-8')
    data_start = pos + 30 + hdr[9] + hdr[10]
    data = binary.byteslice(data_start, hdr[7])
    expect(Zlib.crc32(data)).to eq(hdr[6])
    entry = { name: name, offset: pos, crc: hdr[6], size: hdr[7], data: data.force_encoding('UTF-8') }
    [entry, data_start + hdr[7]]
  end

  def verify_central_directory(binary, pos, entries)
    count = 0
    while binary.byteslice(pos, 4) == "PK\x01\x02".b
      hdr = binary.byteslice(pos, 46).unpack('VvvvvvvVVVvvvvvVV')
      name = binary.byteslice(pos + 46, hdr[10]).force_encoding('UTF-8')
      expect(entries[name]).to include(crc: hdr[7], size: hdr[8], offset: hdr[16])
      count += 1
      pos += 46 + hdr[10] + hdr[11] + hdr[12]
    end
    [count, pos]
  end

  def verify_eocd(binary, pos, cd_start, entry_count, cd_count)
    eocd = binary.byteslice(pos, 22).unpack('VvvvvVVv')
    expect(eocd[0]).to eq(0x06054b50)
    expect(eocd[3]).to eq(entry_count)
    expect(eocd[4]).to eq(cd_count)
    expect(eocd[5]).to eq(pos - cd_start)
    expect(eocd[6]).to eq(cd_start)
  end

  it 'writes a valid OOXML .xlsx with verified CRCs, inlineStr cells (no prefix), and Arabic UTF-8 (🟠 4, 🟡 2)' do
    binary = described_class.build(
      headers: %w[Ticket Subject Phone Notes],
      rows: [
        ['TKT-1001', 'مرحبا بكم في فونيكس أومني', '+15550101001', '=SUM(A1:A2)'],
        ['TKT-1002', 'Special <&> "chars"', '+15550101002', '+cmd|\' /C calc\'!A0'],
        ['TKT-1003', 'Negative & At', '', '-2+3']
      ],
      sheet_name: 'Tickets'
    )

    entries = verify_and_extract_zip(binary)
    expect(entries.keys).to include(
      '[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml'
    )

    doc = REXML::Document.new(entries['xl/worksheets/sheet1.xml'][:data])
    expect(doc.elements.to_a('//c').map { |el| el.attributes['t'] }.uniq).to eq(['inlineStr'])
    texts = doc.elements.to_a('//t').map(&:text)
    expect(texts).to include('Ticket', 'Subject', 'Phone', 'Notes')
    expect(texts).to include('مرحبا بكم في فونيكس أومني')
    expect(texts).to include('+15550101001', '+15550101002')
    expect(texts).to include('=SUM(A1:A2)', "+cmd|' /C calc'!A0", '-2+3')
    expect(texts).to include('Special <&> "chars"')
  end
end
