import { describe, expect, it } from 'vitest'
import { inferGenderFromFodselsnummer, normalizeFodselsnummer } from '../src/studentInfoUtils'

// Synthetic numbers with valid mod-11 control digits (not real people).
const GIRL_LEADING_ZERO = '01020312056'
const BOY_LEADING_ZERO = '01020312137'
const GIRL = '15050749689'
const BOY_D_NUMBER = '41020312120'

describe('fødselsnummer', () => {
  it('reads gender from the 9th digit of a valid number', () => {
    expect(inferGenderFromFodselsnummer(GIRL_LEADING_ZERO)).toBe('girl')
    expect(inferGenderFromFodselsnummer(BOY_LEADING_ZERO)).toBe('boy')
    expect(inferGenderFromFodselsnummer(GIRL)).toBe('girl')
  })

  it('accepts D-numbers and separators', () => {
    expect(inferGenderFromFodselsnummer(BOY_D_NUMBER)).toBe('boy')
    expect(inferGenderFromFodselsnummer('010203 121 37')).toBe('boy')
  })

  it('restores the leading zero Excel drops from numeric cells', () => {
    expect(normalizeFodselsnummer(String(Number(GIRL_LEADING_ZERO)))).toBe(GIRL_LEADING_ZERO)
    // Without padding, the 9th digit of this 10-digit value is "5", which was wrongly read as "boy"
    expect(inferGenderFromFodselsnummer('1020312056')).toBe('girl')
    expect(inferGenderFromFodselsnummer('1020312137')).toBe('boy')
  })

  it('returns unknown instead of guessing when the checksum fails', () => {
    expect(inferGenderFromFodselsnummer('01020312057')).toBeNull()
    expect(inferGenderFromFodselsnummer('15050749688')).toBeNull()
    expect(normalizeFodselsnummer('01020312057')).toBeNull()
  })

  it('rejects values that are not 10 or 11 digits', () => {
    expect(inferGenderFromFodselsnummer('')).toBeNull()
    expect(inferGenderFromFodselsnummer('010203121')).toBeNull()
    expect(inferGenderFromFodselsnummer('010203121370')).toBeNull()
    expect(inferGenderFromFodselsnummer('ukjent')).toBeNull()
  })
})
