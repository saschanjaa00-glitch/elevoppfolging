// Reads uploaded spreadsheets (.xlsx via ExcelJS, .csv via a small built-in parser) into
// header-keyed row objects, and writes .xlsx downloads. Everything happens in memory.
//
// Rows have the same shape SheetJS' sheet_to_json produced, which the import parsers rely on:
// first non-empty row = headers ("__EMPTY" for blank headers, "_1", "_2" … for duplicates),
// blank rows skipped, empty cells omitted, dates as Excel serial numbers.
// Because empty cells are omitted, a row's keys are not the file's columns: use `headers` for that.

export type SheetRowValue = string | number | boolean
export type SheetRow = Record<string, SheetRowValue>

export interface SheetTable {
  // Every column in the header row, in order
  headers: string[]
  rows: SheetRow[]
}

export interface SpreadsheetReadResult extends SheetTable {
  // Workbook creation date from the .xlsx metadata (not available for CSV)
  created?: Date
}

export class UnsupportedSpreadsheetError extends Error {
  constructor() {
    super(
      'Filformatet støttes ikke. Gamle .xls-filer og passordbeskyttede filer må åpnes i Excel og lagres som .xlsx (Excel-arbeidsbok) uten passord.'
    )
    this.name = 'UnsupportedSpreadsheetError'
  }
}

const EXCEL_EPOCH_OFFSET_DAYS = 25569
const MS_PER_DAY = 86_400_000

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]
// OLE compound file: legacy .xls, or an encrypted (password-protected) .xlsx
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

const startsWith = (bytes: Uint8Array, signature: number[]): boolean =>
  bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte)

// Converts an ExcelJS cell value to what SheetJS returned: dates become Excel serial numbers,
// formulas their cached result, rich text/hyperlinks their text. Errors and empty values are dropped.
function toRowValue(value: unknown): SheetRowValue | undefined {
  if (value === null || value === undefined) return undefined
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isNaN(time) ? undefined : time / MS_PER_DAY + EXCEL_EPOCH_OFFSET_DAYS
  }
  if (typeof value === 'string') return value === '' ? undefined : value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'boolean') return value
  if (typeof value !== 'object') return undefined

  const record = value as Record<string, unknown>
  if (Array.isArray(record.richText)) {
    const text = (record.richText as Array<{ text?: unknown }>).map(part => String(part.text ?? '')).join('')
    return text === '' ? undefined : text
  }
  if ('error' in record) return undefined
  if ('formula' in record || 'sharedFormula' in record) return toRowValue(record.result)
  if ('text' in record) return toRowValue(record.text)
  return undefined
}

// SheetJS header naming: blank header -> "__EMPTY"; repeated header -> "<name>_1", "<name>_2", …
function buildHeaders(rawHeaders: Array<SheetRowValue | undefined>): string[] {
  const headers: string[] = []
  rawHeaders.forEach(raw => {
    const base = raw === undefined ? '__EMPTY' : String(raw)
    let name = base
    let counter = 0
    for (const existing of headers) {
      if (existing === name) name = `${base}_${++counter}`
    }
    headers.push(name)
  })
  return headers
}

// grid: one entry per sheet row (in order), each mapping 0-based column index -> value
function gridToTable(grid: Array<Map<number, SheetRowValue>>): SheetTable {
  const nonEmpty = grid.filter(cells => cells.size > 0)
  if (nonEmpty.length === 0) return { headers: [], rows: [] }

  let minCol = Infinity
  let maxCol = -Infinity
  nonEmpty.forEach(cells => cells.forEach((_, col) => {
    minCol = Math.min(minCol, col)
    maxCol = Math.max(maxCol, col)
  }))

  const [headerCells, ...dataRows] = nonEmpty
  const headers = buildHeaders(
    Array.from({ length: maxCol - minCol + 1 }, (_, offset) => headerCells.get(minCol + offset))
  )

  const rows = dataRows.map(cells => {
    const row: SheetRow = {}
    cells.forEach((value, col) => {
      row[headers[col - minCol]] = value
    })
    return row
  })
  return { headers, rows }
}

async function readXlsx(bytes: Uint8Array): Promise<SpreadsheetReadResult> {
  const ExcelJS = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)

  const worksheet = workbook.worksheets[0]
  if (!worksheet) return { headers: [], rows: [] }

  const grid: Array<Map<number, SheetRowValue>> = []
  worksheet.eachRow({ includeEmpty: false }, row => {
    const cells = new Map<number, SheetRowValue>()
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      // ExcelJS repeats the master's value in every merged cell; SheetJS left them empty.
      if (cell.isMerged && cell.master.address !== cell.address) return
      const value = toRowValue(cell.value)
      if (value !== undefined) cells.set(colNumber - 1, value)
    })
    grid.push(cells)
  })

  const created = workbook.created instanceof Date && !Number.isNaN(workbook.created.getTime())
    ? workbook.created
    : undefined
  return { ...gridToTable(grid), created }
}

function decodeText(bytes: Uint8Array): string {
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return new TextDecoder('utf-8').decode(bytes.subarray(3))
  if (startsWith(bytes, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (startsWith(bytes, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // Not valid UTF-8: Norwegian Excel saves "CSV (semikolonseparert)" as Windows-1252
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const DELIMITER_CANDIDATES = [';', ',', '\t', '|']

function detectDelimiter(firstLine: string): string {
  const counts = new Map(DELIMITER_CANDIDATES.map(d => [d, 0]))
  let inQuotes = false
  for (const char of firstLine) {
    if (char === '"') inQuotes = !inQuotes
    else if (!inQuotes && counts.has(char)) counts.set(char, counts.get(char)! + 1)
  }
  let best = ','
  let bestCount = 0
  DELIMITER_CANDIDATES.forEach(d => {
    if (counts.get(d)! > bestCount) {
      best = d
      bestCount = counts.get(d)!
    }
  })
  return best
}

// RFC 4180: quoted fields may contain delimiters, line breaks and doubled quotes.
export function parseCsvText(input: string): SheetRow[] {
  return parseCsvTable(input).rows
}

export function parseCsvTable(input: string): SheetTable {
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input

  let delimiter: string
  const sepLine = text.match(/^sep=(.)\r?\n/i)
  if (sepLine) {
    delimiter = sepLine[1]
    text = text.slice(sepLine[0].length)
  } else {
    delimiter = detectDelimiter(text.split(/\r\n|\n|\r/, 1)[0] ?? '')
  }

  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let inQuotes = false

  const endField = () => {
    record.push(field)
    field = ''
  }
  const endRecord = () => {
    endField()
    records.push(record)
    record = []
  }

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
    } else if (char === '"' && field === '') {
      inQuotes = true
    } else if (char === delimiter) {
      endField()
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1
      endRecord()
    } else {
      field += char
    }
  }
  if (field !== '' || record.length > 0) endRecord()

  const grid = records.map(values => {
    const cells = new Map<number, SheetRowValue>()
    values.forEach((value, col) => {
      if (value !== '') cells.set(col, value)
    })
    return cells
  })
  return gridToTable(grid)
}

// Parses spreadsheet bytes. The format is detected from the content, not the file extension.
export async function parseSpreadsheet(data: ArrayBuffer | Uint8Array, fileName = ''): Promise<SpreadsheetReadResult> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (startsWith(bytes, ZIP_SIGNATURE)) return readXlsx(bytes)
  if (startsWith(bytes, OLE_SIGNATURE) || /\.xls$/i.test(fileName.trim())) throw new UnsupportedSpreadsheetError()

  const text = decodeText(bytes)
  // HTML/XML "spreadsheets" (old Excel 2003 XML or HTML exports saved as .xls)
  if (/^\s*</.test(text)) throw new UnsupportedSpreadsheetError()
  return parseCsvTable(text)
}

export async function readSpreadsheetFile(file: File): Promise<SpreadsheetReadResult> {
  return parseSpreadsheet(await file.arrayBuffer(), file.name)
}

export const describeSpreadsheetError = (error: unknown, fallback: string): string =>
  error instanceof UnsupportedSpreadsheetError ? error.message : fallback

// ── Writing ────────────────────────────────────────────────────────────────

export type SheetCell = string | number | boolean | null | undefined

export interface SheetData {
  name: string
  rows: SheetCell[][]
}

// Excel sheet names: max 31 characters, none of \ / ? * [ ] :, and unique within the workbook.
export function sanitizeSheetName(name: string, used: Set<string> = new Set()): string {
  const base = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31).trim() || 'Ark'
  let candidate = base
  let counter = 1
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${++counter})`
    candidate = base.slice(0, 31 - suffix.length).trim() + suffix
  }
  used.add(candidate.toLowerCase())
  return candidate
}

// Header row from the keys (in first-seen order), then one row per object.
export function objectsToRows(objects: Array<Record<string, SheetCell>>): SheetCell[][] {
  const headers: string[] = []
  objects.forEach(object => Object.keys(object).forEach(key => {
    if (!headers.includes(key)) headers.push(key)
  }))
  return [headers, ...objects.map(object => headers.map(header => object[header]))]
}

export async function buildXlsxBuffer(sheets: SheetData[]): Promise<Uint8Array<ArrayBuffer>> {
  const ExcelJS = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  const usedNames = new Set<string>()
  sheets.forEach(sheet => {
    const worksheet = workbook.addWorksheet(sanitizeSheetName(sheet.name, usedNames))
    sheet.rows.forEach(row => worksheet.addRow(row.map(cell => cell ?? null)))
  })
  // Copy: in Node the result is a pooled Buffer whose underlying ArrayBuffer is larger than the file
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}

export async function downloadXlsx(sheets: SheetData[], fileName: string): Promise<void> {
  const buffer = await buildXlsxBuffer(sheets)
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
