import { readFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import {
  UnsupportedSpreadsheetError,
  buildXlsxBuffer,
  objectsToRows,
  parseCsvText,
  parseSpreadsheet,
  sanitizeSheetName,
} from '../src/spreadsheetIO'

const utf8 = (text: string) => new TextEncoder().encode(text)

describe('CSV import', () => {
  it('keeps Norwegian decimals and leading zeros as text', async () => {
    const { rows } = await parseSpreadsheet(utf8('Navn;Fravær %;Fødselsnummer\nØyvind Ås;6,96;01020312345\n'), 'a.csv')
    expect(rows).toEqual([{ Navn: 'Øyvind Ås', 'Fravær %': '6,96', Fødselsnummer: '01020312345' }])
  })

  it('detects the delimiter and handles quoted delimiters, quotes and line breaks', () => {
    expect(parseCsvText('Navn,Klasse\n"Berg, Anne",1STA\n')).toEqual([{ Navn: 'Berg, Anne', Klasse: '1STA' }])
    expect(parseCsvText('Navn\tKlasse\r\nAnne\t1STA\r\n')).toEqual([{ Navn: 'Anne', Klasse: '1STA' }])
    expect(parseCsvText('Navn;Merknad\nAnne;"Sa ""hei""\nfikk varsel"\n')).toEqual([
      { Navn: 'Anne', Merknad: 'Sa "hei"\nfikk varsel' },
    ])
  })

  it('honours an Excel sep= line', () => {
    expect(parseCsvText('sep=,\nNavn;Del,Klasse\nA;B,1STA\n')).toEqual([{ 'Navn;Del': 'A;B', Klasse: '1STA' }])
  })

  it('parses the bundled sample absence file with every column in place', async () => {
    const { rows } = await parseSpreadsheet(new Uint8Array(readFileSync('sample_absence_data.csv')), 'sample_absence_data.csv')
    expect(rows[0]).toEqual({
      Navn: 'Ola Nordmann',
      Klasse: '1STA',
      Fagnavn: 'Matematikk',
      'H1+H2 % udok. fravær (X, M)': '8.5',
      'H1+H2 timer udok. fravær (X, M)': '12',
      Lærer: 'Jon Andersen',
      Avbrudd: 'No',
    })
    expect(rows.every(row => Object.keys(row).length === 7)).toBe(true)
  })

  it('names blank and repeated headers like SheetJS and skips blank rows', () => {
    expect(parseCsvText('Navn;Navn;;Navn\na;b;c;d\n;;;\n\ne;f;;\n')).toEqual([
      { Navn: 'a', Navn_1: 'b', __EMPTY: 'c', Navn_2: 'd' },
      { Navn: 'e', Navn_1: 'f' },
    ])
  })

  it('decodes UTF-8 with and without BOM, Windows-1252 and UTF-16LE', async () => {
    const expected = [{ Navn: 'Øyvind Ås', Klasse: '1A' }]
    expect((await parseSpreadsheet(utf8('Navn;Klasse\nØyvind Ås;1A\n'))).rows).toEqual(expected)
    expect((await parseSpreadsheet(utf8('\ufeffNavn;Klasse\nØyvind Ås;1A\n'))).rows).toEqual(expected)

    const windows1252 = Uint8Array.from([...'Navn;Klasse\n\xd8yvind \xc5s;1A\n'].map(char => char.charCodeAt(0)))
    expect((await parseSpreadsheet(windows1252)).rows).toEqual(expected)

    const text = 'Navn\tKlasse\r\nØyvind Ås\t1A\r\n'
    const utf16 = new Uint8Array(2 + text.length * 2)
    utf16.set([0xff, 0xfe])
    for (let i = 0; i < text.length; i += 1) {
      utf16[2 + i * 2] = text.charCodeAt(i) & 0xff
      utf16[3 + i * 2] = text.charCodeAt(i) >> 8
    }
    expect((await parseSpreadsheet(utf16)).rows).toEqual(expected)
  })
})

describe('XLSX import', () => {
  it('reads the first sheet in the same shape as SheetJS sheet_to_json', async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Fravær')
    workbook.addWorksheet('Annet').addRow(['ignored'])
    sheet.addRow([])
    sheet.addRow(['Navn', 'Sendt dato', 'Prosent', 'Formel', 'Rik', 'Lenke', 'Feil', 'Bool', 'Navn'])
    sheet.addRow([
      'Øyvind Ås',
      new Date(Date.UTC(2026, 2, 13, 10, 30)),
      6.96,
      { formula: 'C3*2', result: 13.92 },
      { richText: [{ text: 'Ri' }, { text: 'k' }] },
      { text: 'Lenke', hyperlink: 'https://example.invalid' },
      { error: '#N/A' },
      true,
      'dup',
    ])
    sheet.getCell('B3').numFmt = 'dd.mm.yyyy hh:mm'
    sheet.addRow([])
    sheet.addRow(['Merget', 'M', 1])
    sheet.mergeCells('B5:C5')

    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())
    const { rows } = await parseSpreadsheet(bytes, 'fravær.xlsx')

    expect(rows).toEqual([
      {
        Navn: 'Øyvind Ås',
        'Sendt dato': 46094.4375,
        Prosent: 6.96,
        Formel: 13.92,
        Rik: 'Rik',
        Lenke: 'Lenke',
        Bool: true,
        Navn_1: 'dup',
      },
      { Navn: 'Merget', 'Sendt dato': 'M' },
    ])
  })

  it('round-trips the export helper', async () => {
    const bytes = await buildXlsxBuffer([
      { name: 'Eksamen', rows: [['Elev', 'Karakter', 'Tom'], ['Anne', 4, null]] },
      { name: 'Ignored', rows: [['x']] },
    ])
    expect((await parseSpreadsheet(bytes, 'eksamen.xlsx')).rows).toEqual([{ Elev: 'Anne', Karakter: 4 }])
  })
})

describe('unsupported formats', () => {
  it('rejects legacy .xls, password-protected files and HTML/XML "spreadsheets"', async () => {
    const ole = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])
    await expect(parseSpreadsheet(ole, 'gammel.xls')).rejects.toBeInstanceOf(UnsupportedSpreadsheetError)
    await expect(parseSpreadsheet(ole, 'passord.xlsx')).rejects.toBeInstanceOf(UnsupportedSpreadsheetError)
    await expect(parseSpreadsheet(utf8('Navn;Klasse\nA;1A\n'), 'tekst.xls')).rejects.toBeInstanceOf(UnsupportedSpreadsheetError)
    await expect(parseSpreadsheet(utf8('<table><tr><td>Navn</td></tr></table>'), 'eksport.csv')).rejects.toBeInstanceOf(UnsupportedSpreadsheetError)
  })
})

describe('header row', () => {
  // Regression: file-type detection used the first data row's keys, so an Elevfil whose first pupil
  // had no "Fritak i sidemål" value was not recognised (no inntakspoeng, no kjønn).
  const elevfilHeaders = ['Fornavn', 'Etternavn', 'Fødselsnummer', 'Programområde', 'Fritak i sidemål', 'Inntakspoeng']

  it('lists every column even when the first data row leaves some empty (xlsx)', async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Elever')
    sheet.addRow(elevfilHeaders)
    sheet.addRow(['Ola', 'Nordmann', '01020312137', 'STUDIESPESIALISERING', null, 45.3])
    sheet.addRow(['Kari', 'Svensen', '15050749689', 'STUDIESPESIALISERING', 'Assessment exemption', 52.1])
    const { headers, rows } = await parseSpreadsheet(new Uint8Array(await workbook.xlsx.writeBuffer()), 'elevfil.xlsx')

    expect(headers).toEqual(elevfilHeaders)
    expect(Object.keys(rows[0])).not.toContain('Fritak i sidemål')
  })

  it('lists every column even when the first data row leaves some empty (csv)', async () => {
    const csv = `${elevfilHeaders.join(';')}\nOla;Nordmann;01020312137;STUDIESPESIALISERING;;45,3\n`
    const { headers } = await parseSpreadsheet(utf8(csv), 'elevfil.csv')
    expect(headers).toEqual(elevfilHeaders)
  })

  it('returns no headers for an empty file', async () => {
    expect(await parseSpreadsheet(utf8(''), 'tom.csv')).toEqual({ headers: [], rows: [] })
  })
})

describe('export helpers', () => {
  it('builds header rows from object keys in first-seen order', () => {
    expect(objectsToRows([{ Elev: 'A', Snitt: 4.5 }, { Elev: 'B', Klasse: '1STA' }])).toEqual([
      ['Elev', 'Snitt', 'Klasse'],
      ['A', 4.5, undefined],
      ['B', undefined, '1STA'],
    ])
  })

  it('makes sheet names valid and unique for Excel', () => {
    const used = new Set<string>()
    expect(sanitizeSheetName('Upload VG1+VG2+VG3 Standpunkt [alle]', used)).toBe('Upload VG1+VG2+VG3 Standpunkt')
    expect(sanitizeSheetName('Upload VG1+VG2+VG3 Standpunkt [igjen]', used)).toBe('Upload VG1+VG2+VG3 Standpun (2)')
    expect(sanitizeSheetName('a/b:c', used)).toBe('a b c')
  })
})
