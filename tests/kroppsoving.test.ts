import { describe, expect, it } from 'vitest'
import { isKroppsovingSubject, showsKroppsovingExemption, subjectWithExemptionTag } from '../src/studentInfoUtils'

describe('fritak i kroppsøving', () => {
  it('recognises Kroppsøving vg1–vg3 in its fagnavn variants', () => {
    for (const subject of ['Kroppsøving vg1', 'Kroppsøving, vg2', ' kroppsøving vg3 ', 'Kroppsoving vg1', 'Kroppsøving vg2 for elever med kryssløp fra MD eller ID']) {
      expect(isKroppsovingSubject(subject)).toBe(true)
    }
  })

  it('does not match other subjects', () => {
    for (const subject of ['Norsk hovedmål', 'Idrettsfag', 'Toppidrett 1', 'Fysisk aktivitet og helse']) {
      expect(isKroppsovingSubject(subject)).toBe(false)
    }
  })

  it('tags only the Kroppsøving subject, and only for pupils with fritak', () => {
    expect(showsKroppsovingExemption('Kroppsøving vg2', true)).toBe(true)
    expect(showsKroppsovingExemption('Kroppsøving vg2', false)).toBe(false)
    expect(showsKroppsovingExemption('Matematikk 1P', true)).toBe(false)
    expect(subjectWithExemptionTag('Kroppsøving vg2', true)).toBe('Kroppsøving vg2 (F)')
    expect(subjectWithExemptionTag('Kroppsøving vg2', undefined)).toBe('Kroppsøving vg2')
  })
})
