import type { DataStore } from './types'
import {
  buildStudentSubjectKey,
  createAbsenceSubjectClassLookup,
  normalizeMatch,
  normalizeSubjectGroupKey,
  resolveClassFromSubjectLookup,
} from './studentInfoUtils'
import { compareDateStrings, formatDateDdMmYyyy } from './dateUtils'
import { resolveTeacher } from './teacherUtils'
import { meetsThreshold } from './thresholdUtils'

export type MissingWarningEntry = {
  teacher: string
  subject: string
  subjectGroup: string
  studentName: string
  className: string
  percentageAbsence: number
  grunnlagWarningDate: string | null
}

export type MissingWarningSubject = {
  subject: string
  subjectGroup: string
  entries: MissingWarningEntry[]
}

export type TeacherMissingWarnings = {
  teacher: string
  subjects: MissingWarningSubject[]
  studentCount: number
}

export type MessageSegment = { text: string; bold?: boolean }

export type MissingWarningMessage = {
  segments: MessageSegment[]
  text: string
  html: string
}

// Subject rows over the threshold without a fravær warning, one per student, subject group and faglærer.
export const buildMissingWarningEntries = (
  data: Pick<DataStore, 'absences' | 'warnings' | 'grades'>,
  selectedClasses: string[],
  threshold: number,
): MissingWarningEntry[] => {
  const selectedClassSet = new Set(selectedClasses)
  const absenceSubjectClassLookup = createAbsenceSubjectClassLookup(data.absences)
  const warningMap = new Map<string, Array<{ warningType: string; sentDate: string }>>()

  data.warnings.forEach(w => {
    const key = buildStudentSubjectKey(w.navn, w.class, w.subjectGroup)
    if (!warningMap.has(key)) warningMap.set(key, [])
    warningMap.get(key)!.push({ warningType: w.warningType, sentDate: w.sentDate })
  })

  // Faglærer from the grades/vurderinger file (student+subjectGroup -> faglærer)
  const gradeTeacherMap = new Map<string, string>()
  data.grades.forEach(g => {
    if (!g.subjectTeacher) return
    const resolvedClass = g.class?.trim() || resolveClassFromSubjectLookup(absenceSubjectClassLookup, g.navn, g.subjectGroup)
    if (!resolvedClass) return
    const key = buildStudentSubjectKey(g.navn, resolvedClass, g.subjectGroup)
    if (!gradeTeacherMap.has(key)) gradeTeacherMap.set(key, g.subjectTeacher)
  })

  const dedupedEntries = new Map<string, MissingWarningEntry>()

  data.absences
    .filter(record => selectedClassSet.has(record.class) && meetsThreshold(record.percentageAbsence, threshold))
    .forEach(record => {
      const warningKey = buildStudentSubjectKey(record.navn, record.class, record.subjectGroup)
      const warnings = warningMap.get(warningKey) ?? []

      if (warnings.some(w => w.warningType.toLowerCase().includes('frav'))) return

      const grunnlagWarningDates = warnings
        .filter(w => {
          const type = w.warningType.toLowerCase()
          return type.includes('vurdering') || type.includes('grunnlag')
        })
        .map(w => formatDateDdMmYyyy(w.sentDate))

      const latestGrunnlagWarningDate = grunnlagWarningDates.length > 0
        ? [...grunnlagWarningDates].sort((a, b) => compareDateStrings(b, a))[0]
        : null

      // Prefer faglærer from vurderinger file; fall back to absence file teacher
      const gradeTeacher = gradeTeacherMap.get(warningKey)
      const resolvedTeacher = resolveTeacher(record.subject, gradeTeacher ?? record.teacher ?? '').trim() || 'Ukjent'

      const dedupKey = `${normalizeMatch(record.navn)}::${normalizeSubjectGroupKey(record.subjectGroup)}::${normalizeMatch(resolvedTeacher)}`

      const nextEntry: MissingWarningEntry = {
        teacher: resolvedTeacher,
        subject: record.subject,
        subjectGroup: record.subjectGroup,
        studentName: record.navn,
        className: record.class,
        percentageAbsence: record.percentageAbsence,
        grunnlagWarningDate: latestGrunnlagWarningDate,
      }

      const existing = dedupedEntries.get(dedupKey)
      if (!existing || nextEntry.percentageAbsence > existing.percentageAbsence) {
        dedupedEntries.set(dedupKey, nextEntry)
      }
    })

  return Array.from(dedupedEntries.values())
}

// Teachers by name, their subjects by name then group, and students by name.
export const groupMissingWarningsByTeacher = (entries: MissingWarningEntry[]): TeacherMissingWarnings[] => {
  const byTeacher = new Map<string, Map<string, MissingWarningSubject>>()
  entries.forEach(entry => {
    if (!byTeacher.has(entry.teacher)) byTeacher.set(entry.teacher, new Map())
    const subjects = byTeacher.get(entry.teacher)!
    const subjectKey = `${entry.subject}::${entry.subjectGroup}`
    if (!subjects.has(subjectKey)) subjects.set(subjectKey, { subject: entry.subject, subjectGroup: entry.subjectGroup, entries: [] })
    subjects.get(subjectKey)!.entries.push(entry)
  })

  return Array.from(byTeacher.entries())
    .sort(([a], [b]) => a.localeCompare(b, 'nb-NO'))
    .map(([teacher, subjectMap]) => {
      const subjects = Array.from(subjectMap.values())
        .sort((a, b) => a.subject.localeCompare(b.subject, 'nb-NO') || a.subjectGroup.localeCompare(b.subjectGroup, 'nb-NO'))
        .map(subject => ({
          ...subject,
          entries: [...subject.entries].sort((a, b) => a.studentName.localeCompare(b.studentName, 'nb-NO')),
        }))
      const students = new Set(subjects.flatMap(s => s.entries.map(e => `${normalizeMatch(e.studentName)}::${normalizeMatch(e.className)}`)))
      return { teacher, subjects, studentCount: students.size }
    })
}

export const formatMissingWarningPercent = (value: number): string => `${value.toFixed(2).replace('.', ',')}%`

export const subjectLabel = (subject: Pick<MissingWarningSubject, 'subject' | 'subjectGroup'>): string =>
  subject.subjectGroup.trim() ? `${subject.subject} (${subject.subjectGroup.trim()})` : subject.subject

const joinNorwegian = <T>(items: T[], separator: T, lastSeparator: T): T[] =>
  items.flatMap((item, index) => {
    if (index === 0) return [item]
    return [index === items.length - 1 ? lastSeparator : separator, item]
  })

// One row gives its exact percentage; several give the lowest one, e.g. "7,59% og opp".
const percentSummary = (group: TeacherMissingWarnings): string => {
  const percentages = group.subjects.flatMap(subject => subject.entries.map(entry => entry.percentageAbsence))
  const lowest = formatMissingWarningPercent(Math.min(...percentages))
  return percentages.length === 1 ? lowest : `${lowest} og opp`
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

// The subject names are bold in the HTML version; plain text has no markup.
export const buildMissingWarningMessage = (group: TeacherMissingWarnings): MissingWarningMessage => {
  const who = group.studentCount === 1 ? 'en elev' : 'elever'
  const where = group.subjects.length === 1 ? 'i ' : 'i fagene: '
  const segments: MessageSegment[] = [
    { text: `Hei, ser det er ${who} som ligger høyt på fravær (${percentSummary(group)}) som det bør vurderes å sende varsel til ${where}` },
    ...joinNorwegian<MessageSegment>(
      group.subjects.map(subject => ({ text: subjectLabel(subject), bold: true })),
      { text: ', ' },
      { text: ' og ' },
    ),
    { text: '.' },
  ]

  const text = segments.map(s => s.text).join('')
  const html = segments.map(s => (s.bold ? `<b>${escapeHtml(s.text)}</b>` : escapeHtml(s.text))).join('')
  return { segments, text, html }
}
