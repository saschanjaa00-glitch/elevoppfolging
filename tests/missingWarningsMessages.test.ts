import { describe, expect, it } from 'vitest'
import {
  buildMissingWarningEntries,
  buildMissingWarningMessage,
  groupMissingWarningsByTeacher,
} from '../src/missingWarningsUtils'
import type { AbsenceRecord, WarningRecord } from '../src/types'

const absence = (navn: string, subject: string, subjectGroup: string, percentageAbsence: number, teacher = 'Kari Lærer'): AbsenceRecord => ({
  navn,
  class: '1STB',
  subject,
  subjectGroup,
  percentageAbsence,
  hoursAbsence: 1,
  teacher,
  avbrudd: false,
})

const messagesFor = (absences: AbsenceRecord[], warnings: WarningRecord[] = []) =>
  groupMissingWarningsByTeacher(buildMissingWarningEntries({ absences, warnings, grades: [] }, ['1STB'], 5))
    .map(group => ({ teacher: group.teacher, ...buildMissingWarningMessage(group) }))

describe('manglende varsler – meldinger', () => {
  it('uses the singular form for one student in one subject, with the subject in bold', () => {
    const [message] = messagesFor([absence('Ola Nordmann', 'Kroppsøving vg1', '1STB/KRO1017', 9.375)])
    expect(message.text).toBe(
      'Hei, ser det er en elev som ligger høyt på fravær (9,38%) som det bør vurderes å sende varsel til i Kroppsøving vg1 (1STB/KRO1017).'
    )
    expect(message.html).toContain('<b>Kroppsøving vg1 (1STB/KRO1017)</b>')
  })

  it('gives the lowest percentage with "og opp" and lists the subjects in bold when there are several', () => {
    const [message] = messagesFor([
      absence('Ola Nordmann', 'Kroppsøving vg1', '1STB/KRO1017', 9.375),
      absence('Kari Nordmann', 'Kroppsøving vg1', '1STB/KRO1017', 12.5),
      absence('Per Hansen', 'Matematikk 1T', '1STB/MAT1021', 7.59),
      absence('Per Hansen', 'Norsk', '1STB/NOR1260', 8),
    ])
    expect(message.text).toBe(
      'Hei, ser det er elever som ligger høyt på fravær (7,59% og opp) som det bør vurderes å sende varsel til i fagene: '
      + 'Kroppsøving vg1 (1STB/KRO1017), Matematikk 1T (1STB/MAT1021) og Norsk (1STB/NOR1260).'
    )
    expect(message.html).toContain('<b>Kroppsøving vg1 (1STB/KRO1017)</b>, <b>Matematikk 1T (1STB/MAT1021)</b> og <b>Norsk (1STB/NOR1260)</b>.')
  })

  it('uses "og opp" for several students in one subject', () => {
    const [message] = messagesFor([
      absence('Ola Nordmann', 'Kroppsøving vg1', '1STB/KRO1017', 9.375),
      absence('Kari Nordmann', 'Kroppsøving vg1', '1STB/KRO1017', 12.5),
    ])
    expect(message.text).toBe(
      'Hei, ser det er elever som ligger høyt på fravær (9,38% og opp) som det bør vurderes å sende varsel til i Kroppsøving vg1 (1STB/KRO1017).'
    )
  })

  it('leaves out subjects that already have a fravær warning and groups by teacher', () => {
    const messages = messagesFor(
      [
        absence('Ola Nordmann', 'Norsk', '1STB/NOR1260', 8, 'Anne Berg'),
        absence('Ola Nordmann', 'Engelsk', '1STB/ENG1007', 8, 'Bjørn Dahl'),
      ],
      [{ navn: 'Ola Nordmann', class: '1STB', subjectGroup: '1STB/NOR1260', warningType: 'Fravær', sentDate: '01.11.2026', isAdult: false }]
    )
    expect(messages.map(m => m.teacher)).toEqual(['Bjørn Dahl'])
  })

  it('escapes names in the HTML version', () => {
    const [message] = messagesFor([absence('Ola', 'Fag <x>', 'A&B', 7)])
    expect(message.html).toContain('<b>Fag &lt;x&gt; (A&amp;B)</b>')
  })
})
