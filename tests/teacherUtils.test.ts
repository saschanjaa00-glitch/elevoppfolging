import { describe, expect, it } from 'vitest'
import { resolveTeacher } from '../src/teacherUtils'

describe('resolveTeacher', () => {
  it('replaces the teacher for all toppidrett subjects', () => {
    for (const subject of ['Toppidrett 1', 'toppidrett 3', 'Toppidrett og prestasjonsutvikling 2', ' Toppidrett  og prestasjonsutvikling 3 ']) {
      expect(resolveTeacher(subject, 'Anne Berg')).toBe('Avhenger av idrett')
    }
  })

  it('keeps the teacher for other subjects', () => {
    expect(resolveTeacher('Idrettsfag', 'Anne Berg')).toBe('Anne Berg')
    expect(resolveTeacher('Toppidrett 4', 'Anne Berg')).toBe('Anne Berg')
  })
})
