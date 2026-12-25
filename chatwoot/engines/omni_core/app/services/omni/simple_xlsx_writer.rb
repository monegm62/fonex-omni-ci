# frozen_string_literal: true

require 'cgi'
require 'zlib'

module Omni
  # Zero-dependency pure-Ruby OOXML (.xlsx) generator using stored ZIP entries + Zlib.crc32 (🟠 4).
  # Writes every cell as an XML-escaped `inlineStr` (never evaluated as a formula) and preserves UTF-8 Arabic text.
  class SimpleXlsxWriter
    CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    INVALID_XML_CTRL_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/

    CONTENT_TYPES_XML = <<~XML
      <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml"
          ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml"
          ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        <Override PartName="/xl/styles.xml"
          ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
      </Types>
    XML

    ROOT_RELS_XML = <<~XML
      <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1"
          Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
          Target="xl/workbook.xml"/>
      </Relationships>
    XML

    WORKBOOK_RELS_XML = <<~XML
      <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1"
          Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
          Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2"
          Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"
          Target="styles.xml"/>
      </Relationships>
    XML

    STYLES_XML = <<~XML
      <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <fonts count="2">
          <font><sz val="11"/><name val="Calibri"/></font>
          <font><b/><sz val="11"/><color rgb="FF1B2559"/><name val="Calibri"/></font>
        </fonts>
        <fills count="3">
          <fill><patternFill patternType="none"/></fill>
          <fill><patternFill patternType="gray125"/></fill>
          <fill><patternFill patternType="solid"><fgColor rgb="FFE0F2F5"/><bgColor indexed="64"/></patternFill></fill>
        </fills>
        <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
        <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
        <cellXfs count="2">
          <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
          <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
        </cellXfs>
        <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
      </styleSheet>
    XML

    def self.build(headers:, rows:, sheet_name: 'Sheet1')
      new(headers: headers, rows: rows, sheet_name: sheet_name).to_binary
    end

    def initialize(headers:, rows:, sheet_name: 'Sheet1')
      @headers = Array(headers)
      @rows = Array(rows)
      @sheet_name = sheet_name.to_s.gsub(%r{[:\\/?*\[\]]}, ' ').strip[0, 31].presence || 'Sheet1'
    end

    def to_binary
      entries = [
        ['[Content_Types].xml', CONTENT_TYPES_XML],
        ['_rels/.rels', ROOT_RELS_XML],
        ['xl/workbook.xml', workbook_xml],
        ['xl/_rels/workbook.xml.rels', WORKBOOK_RELS_XML],
        ['xl/styles.xml', STYLES_XML],
        ['xl/worksheets/sheet1.xml', sheet_xml]
      ]
      build_stored_zip(entries)
    end

    private

    def workbook_xml
      escaped = CGI.escapeHTML(@sheet_name)
      <<~XML
        <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets><sheet name="#{escaped}" sheetId="1" r:id="rId1"/></sheets>
        </workbook>
      XML
    end

    def sheet_xml
      out = +'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      out << '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
      out << build_row_xml(@headers, 1, style_index: 1)
      @rows.each_with_index { |row, idx| out << build_row_xml(row, idx + 2) }
      out << '</sheetData></worksheet>'
      out
    end

    def build_row_xml(values, row_num, style_index: nil)
      style_attr = style_index ? " s=\"#{style_index}\"" : ''
      cells = Array(values).each_with_index.map do |val, col_idx|
        ref = "#{column_letters(col_idx)}#{row_num}"
        safe = sanitize_cell(val)
        "<c r=\"#{ref}\" t=\"inlineStr\"#{style_attr}><is><t xml:space=\"preserve\">#{CGI.escapeHTML(safe)}</t></is></c>"
      end
      "<row r=\"#{row_num}\">#{cells.join}</row>"
    end

    def sanitize_cell(value)
      value.to_s.encode('UTF-8', invalid: :replace, undef: :replace, replace: '').gsub(INVALID_XML_CTRL_REGEX, '')
    end

    def column_letters(zero_index)
      n = zero_index + 1
      str = +''
      while n.positive?
        rem = (n - 1) % 26
        str.prepend((65 + rem).chr)
        n = (n - 1) / 26
      end
      str
    end

    def build_stored_zip(entries)
      body = +''.b
      central = +''.b
      entries.each do |name, content|
        name_bytes = name.encode('UTF-8').b
        data_bytes = content.encode('UTF-8').b
        crc = Zlib.crc32(data_bytes)
        offset = body.bytesize

        body << [0x04034b50, 20, 0x0800, 0, 0, 0x0021, crc, data_bytes.bytesize, data_bytes.bytesize,
                 name_bytes.bytesize, 0].pack('VvvvvvVVVvv')
        body << name_bytes << data_bytes

        central << [0x02014b50, 20, 20, 0x0800, 0, 0, 0x0021, crc, data_bytes.bytesize, data_bytes.bytesize,
                    name_bytes.bytesize, 0, 0, 0, 0, 0, offset].pack('VvvvvvvVVVvvvvvVV')
        central << name_bytes
      end

      eocd = [0x06054b50, 0, 0, entries.size, entries.size, central.bytesize, body.bytesize, 0].pack('VvvvvVVv')
      body << central << eocd
    end
  end
end
