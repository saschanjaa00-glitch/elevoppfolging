import type { AbsenceRecord, StudentGender, StudentInfoRecord } from './types'

export const normalizeMatch = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '')

const FNR_CONTROL_WEIGHTS_1 = [3, 7, 6, 1, 8, 9, 4, 5, 2]
const FNR_CONTROL_WEIGHTS_2 = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]

// Mod-11 control digit; null when the remainder gives 10, which no valid number has.
const fnrControlDigit = (digits: number[], weights: number[]): number | null => {
  const remainder = weights.reduce((sum, weight, index) => sum + weight * digits[index], 0) % 11
  const control = remainder === 0 ? 0 : 11 - remainder
  return control === 10 ? null : control
}

// Returns the 11-digit fødselsnummer (also D- and H-numbers), or null when it is not valid.
export const normalizeFodselsnummer = (value: string): string | null => {
  let digits = (value ?? '').replace(/\D/g, '')
  // Excel drops the leading zero (birth day 01–09) when the column is stored as numbers.
  if (digits.length === 10) digits = `0${digits}`
  if (digits.length !== 11) return null

  const numbers = Array.from(digits, Number)
  if (fnrControlDigit(numbers, FNR_CONTROL_WEIGHTS_1) !== numbers[9]) return null
  if (fnrControlDigit(numbers, FNR_CONTROL_WEIGHTS_2) !== numbers[10]) return null
  return digits
}

// The 9th digit is even for girls and odd for boys. Invalid numbers give null (unknown) instead of a guess.
export const inferGenderFromFodselsnummer = (value: string): StudentGender | null => {
  const fodselsnummer = normalizeFodselsnummer(value)
  if (!fodselsnummer) return null
  return Number(fodselsnummer[8]) % 2 === 0 ? 'girl' : 'boy'
}

// How many of the pupils shown have a gender, i.e. a valid fødselsnummer in the Elevfil.
export interface GenderCoverage {
  studentInfoLoaded: boolean
  total: number
  withGender: number
}

// Whether the girls/boys averages can be shown, and a sentence saying why not or
// who is left out. Used as the tooltip on the Kjønnssnitt buttons.
export const describeGenderCoverage = ({ studentInfoLoaded, total, withGender }: GenderCoverage): { available: boolean; message: string } => {
  if (!studentInfoLoaded) {
    return {
      available: false,
      message: 'Kjønnssnitt er ikke tilgjengelig: ingen elevfil er lastet opp. Kjønn leses fra fødselsnummeret i elevfilen.',
    }
  }
  if (withGender === 0) {
    return {
      available: false,
      message: 'Kjønnssnitt er ikke tilgjengelig: elevfilen har ingen gyldige fødselsnumre. Legg til kolonnen «Fødselsnummer» (11 siffer) i elevfilen og last opp på nytt.',
    }
  }
  const missing = total - withGender
  if (missing > 0) {
    return {
      available: true,
      message: `${missing} av ${total} elever mangler gyldig fødselsnummer eller finnes ikke i elevfilen, og er ikke med i kjønnssnittet.`,
    }
  }
  return { available: true, message: 'Kjønn leses fra fødselsnummeret i elevfilen.' }
}

export const buildStudentClassKey = (navn: string, className?: string): string => {
  const normalizedName = normalizeMatch(navn)
  const normalizedClass = normalizeMatch(className ?? '')
  return normalizedClass ? `${normalizedName}::${normalizedClass}` : normalizedName
}

export const buildStudentSubjectKey = (navn: string, className: string | undefined, subjectGroup: string): string => {
  const studentKey = buildStudentClassKey(navn, className)
  const normalizedSubjectGroup = normalizeSubjectGroupKey(subjectGroup)
  return normalizedSubjectGroup ? `${studentKey}::${normalizedSubjectGroup}` : studentKey
}

const buildNameSubjectLookupKey = (navn: string, subjectGroup: string): string =>
  `${normalizeMatch(navn)}::${normalizeSubjectGroupKey(subjectGroup)}`

export const createAbsenceSubjectClassLookup = (
  absences: Array<Pick<AbsenceRecord, 'navn' | 'class' | 'subjectGroup'>>
): Map<string, string | null> => {
  const lookup = new Map<string, string | null>()

  absences.forEach(record => {
    const key = buildNameSubjectLookupKey(record.navn, record.subjectGroup)
    const className = record.class?.trim() ?? ''
    if (!key || !className) return

    const existing = lookup.get(key)
    if (existing === undefined) {
      lookup.set(key, className)
      return
    }

    if (existing !== null && normalizeMatch(existing) !== normalizeMatch(className)) {
      lookup.set(key, null)
    }
  })

  return lookup
}

export const resolveClassFromSubjectLookup = (
  lookup: Map<string, string | null>,
  navn: string,
  subjectGroup: string,
): string | undefined => {
  const resolved = lookup.get(buildNameSubjectLookupKey(navn, subjectGroup))
  return resolved ?? undefined
}

export const normalizeSubjectGroupKey = (value: string): string => {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return ''

  // Some files include class prefix in subjectGroup, e.g. "3STC/NOR1268".
  const slashParts = trimmed.split('/')
  const tail = slashParts[slashParts.length - 1]?.trim() ?? trimmed

  return normalizeMatch(tail || trimmed)
}

export const isNorskSubject = (subject: string): boolean =>
  normalizeMatch(subject).includes('norsk')

// Kroppsøving vg1–vg3 in all its fagnavn variants ("Kroppsøving vg1", "Kroppsøving, vg2", …).
export const isKroppsovingSubject = (subject: string): boolean =>
  /^kropps[øo]ving\b/i.test((subject ?? '').trim())

// "F" tag: the pupil has fritak i kroppsøving, shown on the pupil's Kroppsøving subject.
export const KROPPSOVING_EXEMPTION_TAG = 'F'
export const KROPPSOVING_EXEMPTION_TITLE = 'Fritak i kroppsøving'

export const showsKroppsovingExemption = (subject: string, kroppsovingExemption: boolean | undefined): boolean =>
  Boolean(kroppsovingExemption) && isKroppsovingSubject(subject)

// Subject label for text exports (Excel/Word): "Kroppsøving vg2 (F)".
export const subjectWithExemptionTag = (subject: string, kroppsovingExemption: boolean | undefined): string =>
  showsKroppsovingExemption(subject, kroppsovingExemption) ? `${subject} (${KROPPSOVING_EXEMPTION_TAG})` : subject

export const hasTalentProgramTag = (className: string, programArea?: string): boolean => {
  if (!programArea) return false
  const normalizedClass = className.trim().toUpperCase()
  const normalizedProgram = programArea.trim().toUpperCase()
  return ['1STA', '2STA', '3STA'].includes(normalizedClass) && /-T-?$/.test(normalizedProgram)
}

export const getDisplayClassName = (className: string, programArea?: string): string =>
  hasTalentProgramTag(className, programArea) ? `${className} T` : className

export const findStudentInfo = (
  studentInfo: StudentInfoRecord[],
  navn: string,
  className?: string
): StudentInfoRecord | undefined => {
  const normalizedName = normalizeMatch(navn)
  const normalizedClass = className ? normalizeMatch(className) : ''

  return studentInfo.find(info => {
    if (normalizeMatch(info.navn) !== normalizedName) return false
    if (!className || !info.class) return true
    return normalizeMatch(info.class) === normalizedClass
  })
}

export const createStudentInfoLookup = (studentInfo: StudentInfoRecord[]): Map<string, StudentInfoRecord> => {
  const lookup = new Map<string, StudentInfoRecord>()

  studentInfo.forEach(info => {
    if (!info.class) return
    const classKey = buildStudentClassKey(info.navn, info.class)
    if (!classKey) return
    lookup.set(classKey, info)
  })

  return lookup
}

export const findStudentInfoInLookup = (
  lookup: Map<string, StudentInfoRecord>,
  navn: string,
  className?: string
): StudentInfoRecord | undefined => {
  return className ? lookup.get(buildStudentClassKey(navn, className)) : undefined
}

export const getSortNameParts = (
  lookup: Map<string, StudentInfoRecord>,
  navn: string,
  className?: string
): { lastName: string; firstName: string } => {
  const info = findStudentInfoInLookup(lookup, navn, className)
  const lastNameFromInfo = info?.etternavn?.trim() ?? ''
  const firstNameFromInfo = info?.fornavn?.trim() ?? ''
  if (lastNameFromInfo || firstNameFromInfo) {
    return {
      lastName: lastNameFromInfo || navn.trim(),
      firstName: firstNameFromInfo || '',
    }
  }

  const parts = navn.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { lastName: '', firstName: '' }
  if (parts.length === 1) return { lastName: parts[0], firstName: '' }
  return {
    lastName: parts[parts.length - 1],
    firstName: parts.slice(0, -1).join(' '),
  }
}

export const compareByLastName = (
  lookup: Map<string, StudentInfoRecord>,
  className: string | undefined,
  aName: string,
  bName: string
): number => {
  const a = getSortNameParts(lookup, aName, className)
  const b = getSortNameParts(lookup, bName, className)
  const lastNameCompare = a.lastName.localeCompare(b.lastName, 'nb-NO')
  if (lastNameCompare !== 0) return lastNameCompare
  const firstNameCompare = a.firstName.localeCompare(b.firstName, 'nb-NO')
  if (firstNameCompare !== 0) return firstNameCompare
  return aName.localeCompare(bName, 'nb-NO')
}

export const formatIntakePoints = (intakePoints: number | null): {
  label: string
  tone: 'green' | 'slate'
  empty: boolean
} => {
  if (intakePoints === null || Number.isNaN(intakePoints)) {
    return { label: '', tone: 'green', empty: true }
  }

  if (intakePoints === 400 || intakePoints === 900) {
    return { label: String(intakePoints), tone: 'green', empty: false }
  }

  if (intakePoints > 900 && intakePoints < 1000) {
    return {
      label: ((intakePoints - 900) / 10).toFixed(2).replace('.', ','),
      tone: 'green',
      empty: false,
    }
  }

  if (intakePoints > 400 && intakePoints < 500) {
    return {
      label: ((intakePoints - 400) / 10).toFixed(2).replace('.', ','),
      tone: 'slate',
      empty: false,
    }
  }

  return {
    label: String(intakePoints).replace('.', ','),
    tone: intakePoints >= 900 ? 'green' : 'slate',
    empty: false,
  }
}
