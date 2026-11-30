import { useDeferredValue, useEffect, useImperativeHandle, useMemo, useState } from 'react'
import type { Ref } from 'react'
import type { AbsenceRecord, DataStore, PresetRecord, StudentAbsenceSummary } from '../types'
import { Eye, X, FileText } from 'lucide-react'
import StudentDetail from './StudentDetail'
import { resolveTeacher } from '../teacherUtils'
import {
  buildStudentClassKey,
  buildStudentSubjectKey,
  createAbsenceSubjectClassLookup,
  createStudentInfoLookup,
  findStudentInfoInLookup,
  formatIntakePoints,
  getDisplayClassName,
  hasTalentProgramTag,
  isNorskSubject,
  KROPPSOVING_EXEMPTION_TAG,
  KROPPSOVING_EXEMPTION_TITLE,
  normalizeMatch,
  normalizeSubjectGroupKey,
  resolveClassFromSubjectLookup,
  showsKroppsovingExemption,
  subjectWithExemptionTag,
} from '../studentInfoUtils'
import { compareDateStrings, formatDateDdMmYyyy, parseFlexibleDate, todayDdMmYyyy, warningDateColorClass } from '../dateUtils'
import { sanitizeFilenamePart } from '../securityUtils'
import { DEFAULT_ABSENCE_THRESHOLD, meetsThreshold } from '../thresholdUtils'
import { annualHoursOf } from '../gradeAbsenceUtils'

interface StudentListProps {
  data: DataStore
  selectedClasses: string[]
  threshold: number
  studentSearch: string
  kontaktlaererSearch: string
  faglaererSearch: string
  missingWarningsOnly: boolean
  warnedOnVurdering: boolean
  vurderingFromDate: string
  lowGradeFilter: string[]
  gradeHalvaar?: 'H1' | 'H2' | 'begge'
  filterLogic?: 'og' | 'eller'
  fullRapport: boolean
  fullRapportInclude2: boolean
  noFilter: boolean
  warningCountFilterEnabled: boolean
  warningCountThreshold: number
  sortByWarningCountDesc: boolean
  includeFravaerWarnings: boolean
  includeGrunnlagWarnings: boolean
  // Only pupils with the ticked fritak types (either one when both are ticked)
  onlySidemalExemption?: boolean
  onlyKroppsovingExemption?: boolean
  showTotalAbsence?: boolean
  includeRInTotal?: boolean
  filterByTotalAbsence?: boolean
  presets?: PresetRecord[]
  // Lets the sidebar export menu run the list exports; the buttons live there, the logic stays here.
  exportRef?: Ref<StudentListExportHandle>
  onVisibleCountChange?: (count: number) => void
}

export interface StudentListExportHandle {
  exportPdf: (layout: 'combined' | 'per-student') => void
  openSamletOversikt: () => void
  exportExcelliste: () => void
  exportOppfolgingsark: () => void
  openOppfolgingsoversikt: () => void
  exportMissingWarnings: (mode: 'detailed' | 'summary') => void
}

const LOW_GRADES = ['IV', '1', '2']

type TotalAbsence = { totalPercentage?: number; rPercentage?: number }

// Udok. % plus D and (!) hours as % of årstimer. R is kept separate so it can be toggled.
const totalAbsenceOf = (record: AbsenceRecord): TotalAbsence => {
  if (record.documentedHours === undefined && record.exclamationHours === undefined && record.rHours === undefined) return {}
  const extraHours = (record.documentedHours ?? 0) + (record.exclamationHours ?? 0)
  const rHours = record.rHours ?? 0
  const annualHours = annualHoursOf(record)
  if (annualHours === null) {
    return extraHours === 0 && rHours === 0 ? { totalPercentage: record.percentageAbsence, rPercentage: 0 } : {}
  }
  return {
    totalPercentage: record.percentageAbsence + (extraHours / annualHours) * 100,
    rPercentage: (rHours / annualHours) * 100,
  }
}

const displayedTotalOf = (totals: TotalAbsence, includeR: boolean): number | undefined =>
  totals.totalPercentage === undefined ? undefined : totals.totalPercentage + (includeR ? totals.rPercentage ?? 0 : 0)

let jsPdfModulePromise: Promise<typeof import('jspdf')> | null = null
let docxModulePromise: Promise<typeof import('docx')> | null = null
let excelJsModulePromise: Promise<typeof import('exceljs')> | null = null

const loadJsPdf = async () => {
  if (!jsPdfModulePromise) jsPdfModulePromise = import('jspdf')
  return jsPdfModulePromise
}

const loadDocx = async () => {
  if (!docxModulePromise) docxModulePromise = import('docx')
  return docxModulePromise
}

const loadExcelJs = async () => {
  if (!excelJsModulePromise) excelJsModulePromise = import('exceljs')
  return excelJsModulePromise
}

const exportTimestamp = (): string => {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `${todayDdMmYyyy()}_${hh}${mm}${ss}`
}

const buildSingleStudentExportName = (className: string, extension: 'pdf' | 'docx'): string =>
  `oppfolgingsark_klasse-${sanitizeFilenamePart(className)}_${exportTimestamp()}.${extension}`

const isFravaerWarning = (warningType: string): boolean =>
  warningType.toLowerCase().includes('frav')

const isGrunnlagWarning = (warningType: string): boolean => {
  const normalized = warningType.toLowerCase()
  return normalized.includes('vurdering') || normalized.includes('grunnlag')
}

const shouldCountWarningType = (
  warningType: string,
  includeFravaerWarnings: boolean,
  includeGrunnlagWarnings: boolean
): boolean => {
  if (includeFravaerWarnings && isFravaerWarning(warningType)) return true
  if (includeGrunnlagWarnings && isGrunnlagWarning(warningType)) return true
  return false
}

const getStudentWarningCount = (
  student: StudentAbsenceSummary,
  includeFravaerWarnings: boolean,
  includeGrunnlagWarnings: boolean
): number =>
  student.subjects.reduce(
    (count, subject) => count + subject.warnings.filter(warning =>
      shouldCountWarningType(warning.warningType, includeFravaerWarnings, includeGrunnlagWarnings)
    ).length,
    0
  )

export default function StudentList({
  data,
  selectedClasses,
  threshold,
  studentSearch,
  kontaktlaererSearch,
  faglaererSearch,
  missingWarningsOnly,
  warnedOnVurdering,
  vurderingFromDate,
  lowGradeFilter,
  gradeHalvaar = 'begge',
  filterLogic = 'eller',
  fullRapport,
  fullRapportInclude2,
  noFilter,
  warningCountFilterEnabled,
  warningCountThreshold,
  sortByWarningCountDesc,
  includeFravaerWarnings,
  includeGrunnlagWarnings,
  onlySidemalExemption = false,
  onlyKroppsovingExemption = false,
  showTotalAbsence = false,
  includeRInTotal = false,
  filterByTotalAbsence = false,
  presets = [],
  exportRef,
  onVisibleCountChange,
}: StudentListProps) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [showOversiktModal, setShowOversiktModal] = useState(false)
  const [showSamletDialog, setShowSamletDialog] = useState(false)
  const [samletMode, setSamletMode] = useState<'samlet' | 'per-person'>('samlet')
  // null = default selection (Rådgiver and Trinnleder roles)
  const [samletRoles, setSamletRoles] = useState<string[] | null>(null)
  // People unticked in the per-person list, keyed by rolle + navn.
  const [samletExcluded, setSamletExcluded] = useState<string[]>([])
  const [isExportingSamlet, setIsExportingSamlet] = useState(false)
  const deferredStudentSearch = useDeferredValue(studentSearch)
  const selectedClassSet = useMemo(() => new Set(selectedClasses), [selectedClasses])
  const classData = useMemo(
    () => data.absences.filter(a => selectedClassSet.has(a.class)),
    [data.absences, selectedClassSet]
  )
  const studentInfoLookup = useMemo(() => createStudentInfoLookup(data.studentInfo), [data.studentInfo])
  const absenceSubjectClassLookup = useMemo(
    () => createAbsenceSubjectClassLookup(data.absences),
    [data.absences]
  )
  const warningLookup = useMemo(() => {
    const warningMap = new Map<string, Array<{ warningType: string; sentDate: string }>>()
    // Fallback map keyed by normalizedName::normalizedSubjectGroup (no class) for class-mismatch tolerance
    const warningMapNoClass = new Map<string, Array<{ warningType: string; sentDate: string }>>()
    const studentAdultMap = new Map<string, boolean>()
    data.warnings.forEach(warning => {
      const key = buildStudentSubjectKey(warning.navn, warning.class, warning.subjectGroup)
      if (!warningMap.has(key)) warningMap.set(key, [])
      warningMap.get(key)!.push({ warningType: warning.warningType, sentDate: warning.sentDate })
      const noClassKey = `${normalizeMatch(warning.navn)}::${normalizeSubjectGroupKey(warning.subjectGroup)}`
      if (!warningMapNoClass.has(noClassKey)) warningMapNoClass.set(noClassKey, [])
      warningMapNoClass.get(noClassKey)!.push({ warningType: warning.warningType, sentDate: warning.sentDate })
      const studentKey = buildStudentClassKey(warning.navn, warning.class)
      if (!studentAdultMap.has(studentKey) || warning.isAdult) {
        studentAdultMap.set(studentKey, warning.isAdult)
      }
    })
    return { warningMap, warningMapNoClass, studentAdultMap }
  }, [data.warnings])

  const gradeLookup = useMemo(() => {
    const gradeMap = new Map<string, string>()
    const gradeMapT2 = new Map<string, string>()
    const subjectTeacherMap = new Map<string, string>()
    data.grades.forEach(g => {
      const halvar = g.halvår.toString().trim().toLowerCase()
      const isT1 = halvar === '1' || halvar.includes('1')
      const isT2 = !isT1 && (halvar === '2' || halvar.includes('2'))
      if (isT1 || isT2) {
        const resolvedClass = g.class?.trim() || resolveClassFromSubjectLookup(absenceSubjectClassLookup, g.navn, g.subjectGroup)
        if (!resolvedClass) return
        const key = buildStudentSubjectKey(g.navn, resolvedClass, g.subjectGroup)
        if (isT1 && !gradeMap.has(key)) gradeMap.set(key, g.grade)
        if (isT2 && !gradeMapT2.has(key)) gradeMapT2.set(key, g.grade)
        if (g.subjectTeacher && !subjectTeacherMap.has(key)) subjectTeacherMap.set(key, g.subjectTeacher)
      }
    })
    return { gradeMap, gradeMapT2, subjectTeacherMap }
  }, [data.grades, absenceSubjectClassLookup])

  const presetRoleMappings = useMemo(() => {
    const result: Record<string, Record<string, string[]>> = {}
    presets.forEach(p => {
      if (!result[p.rolle]) result[p.rolle] = {}
      result[p.rolle][p.navn] = p.klasser
    })
    return result
  }, [presets])

  const presetRoles = useMemo(
    () => Object.keys(presetRoleMappings).sort((a, b) => a.localeCompare(b, 'nb-NO')),
    [presetRoleMappings]
  )
  const activeSamletRoles = samletRoles
    ?? presetRoles.filter(role => /radgiver|trinnleder/.test(normalizeMatch(role)))

  const ownerForClass = (className: string, mapping: Record<string, string[]>) => {
    const found = Object.entries(mapping).find(([, classes]) => classes.includes(className))
    return found?.[0] ?? 'Ukjent'
  }

  const ownerForClassByRole = (className: string, role: string) => {
    const mapping = presetRoleMappings[role]
    if (!mapping) return 'Ukjent'
    return ownerForClass(className, mapping)
  }

  const dateColor = (dateStr: string): string => warningDateColorClass(dateStr)

  const groupWarnings = (warnings: Array<{ warningType: string; sentDate: string }>) => {
    const getLabel = (wt: string) => {
      const l = wt.toLowerCase()
      if (l.includes('frav')) return 'Fravær'
      if (l.includes('vurdering') || l.includes('grunnlag')) return 'Grunnlag'
      return wt
    }
    const labelOrder = (l: string) =>
      l === 'Fravær' ? 0 : l === 'Grunnlag' ? 1 : 2
    const grouped = new Map<string, { display: string; iso: string }[]>()
    warnings.forEach(w => {
      const label = getLabel(w.warningType)
      if (!grouped.has(label)) grouped.set(label, [])
      if (w.sentDate) grouped.get(label)!.push({ display: formatDateDdMmYyyy(w.sentDate), iso: w.sentDate })
    })
    grouped.forEach((entries, label) =>
      grouped.set(
        label,
        [...entries].sort((a, b) => compareDateStrings(a.iso, b.iso))
      )
    )
    return Array.from(grouped.entries()).sort(
      ([a], [b]) => labelOrder(a) - labelOrder(b)
    )
  }

  const formatWarningSummary = (warnings: Array<{ warningType: string; sentDate: string }>) => {
    const grouped = groupWarnings(warnings)
    if (grouped.length === 0) return 'Ingen varsler sendt'

    return grouped
      .map(([label, entries]) => {
        const shortLabel = label === 'Fravær' ? 'F' : label === 'Grunnlag' ? 'G' : label
        return `${shortLabel}: ${entries.map(e => e.display).join(', ')}`
      })
      .join('   |   ')
  }

  const normalizeTeacherSearch = (value: string): string =>
    value
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

  const matchesTeacherNameSearch = (teacherName: string, query: string): boolean => {
    const normalizedQuery = normalizeTeacherSearch(query)
    if (!normalizedQuery) return true

    const queryTokens = normalizedQuery.split(' ').filter(Boolean)
    if (queryTokens.length === 0) return true

    const candidateTokens = normalizeTeacherSearch(teacherName).split(' ').filter(Boolean)
    return queryTokens.every(token => candidateTokens.some(candidate => candidate.includes(token)))
  }

  const studentSummaries = useMemo(() => {
    const { warningMap, warningMapNoClass, studentAdultMap } = warningLookup
    const { gradeMap, gradeMapT2, subjectTeacherMap } = gradeLookup
    const classDataByStudent = new Map<string, typeof classData>()

    const effectiveLowGrades = fullRapport
      ? (fullRapportInclude2 ? ['IV', '1', '2'] : ['IV', '1'])
      : LOW_GRADES
    const lowGradeSet = new Set(lowGradeFilter)
    const effectiveLowGradeSet = new Set(effectiveLowGrades.map(g => g.toUpperCase()))

    const shouldIncludeSubject = (percentageAbsence: number, grade: string | undefined, gradeT2: string | undefined): boolean => {
      if (noFilter) return true

      const overThreshold = meetsThreshold(percentageAbsence, threshold)

      // Pick which grade(s) to check based on gradeHalvaar
      const gradesToCheck: (string | undefined)[] =
        gradeHalvaar === 'H1' ? [grade] :
        gradeHalvaar === 'H2' ? [gradeT2] :
        [grade, gradeT2]

      const matchesSelectedGrade = gradesToCheck.some(g => g !== undefined && lowGradeSet.has(g))
      const matchesFullRapportGrade = gradesToCheck.some(g => g !== undefined && effectiveLowGradeSet.has(g.toUpperCase()))

      if (fullRapport) return overThreshold || matchesFullRapportGrade
      if (lowGradeFilter.length > 0) {
        return filterLogic === 'og'
          ? overThreshold && matchesSelectedGrade
          : overThreshold || matchesSelectedGrade
      }
      return overThreshold
    }

    const filterPercentageOf = (percentageAbsence: number, totals: TotalAbsence): number =>
      filterByTotalAbsence ? displayedTotalOf(totals, includeRInTotal) ?? percentageAbsence : percentageAbsence

    const summaryMap = new Map<string, StudentAbsenceSummary>()
    const subjectKeysBySummary = new Map<string, Set<string>>()
    const studentInfoCache = new Map<string, ReturnType<typeof findStudentInfoInLookup>>()

    classData.forEach(record => {
      const studentNorm = normalizeMatch(record.navn)
      const key = `${record.class}::${record.navn}`
      const warningKey = buildStudentSubjectKey(record.navn, record.class, record.subjectGroup)
      const noClassWarningKey = `${normalizeMatch(record.navn)}::${normalizeSubjectGroupKey(record.subjectGroup)}`
      const warnings = warningMap.get(warningKey) ?? warningMapNoClass.get(noClassWarningKey) ?? []
      const hasSubjectWarning = warnings.length > 0
      const grade = gradeMap.get(warningKey)
      const gradeT2 = gradeMapT2.get(warningKey)
      const subjectTeacher = subjectTeacherMap.get(warningKey) ?? record.teacher
      const totals = totalAbsenceOf(record)
      const includeSubject = shouldIncludeSubject(filterPercentageOf(record.percentageAbsence, totals), grade, gradeT2)

      const studentInfoKey = buildStudentClassKey(record.navn, record.class)
      if (!studentInfoCache.has(studentInfoKey)) {
        studentInfoCache.set(studentInfoKey, findStudentInfoInLookup(studentInfoLookup, record.navn, record.class))
      }
      const matchedStudentInfo = studentInfoCache.get(studentInfoKey)
      const isAdult = matchedStudentInfo?.isAdult ?? studentAdultMap.get(studentInfoKey) ?? false

      if (!classDataByStudent.has(studentNorm)) classDataByStudent.set(studentNorm, [])
      classDataByStudent.get(studentNorm)!.push(record)

      const subjectDedupKey = `${record.subject}::${record.subjectGroup}`

      if (!summaryMap.has(key)) {
        const subjectKeys = new Set<string>()
        if (includeSubject) subjectKeys.add(subjectDedupKey)
        subjectKeysBySummary.set(key, subjectKeys)

        summaryMap.set(key, {
          navn: record.navn,
          className: record.class,
          maxPercentage: record.percentageAbsence,
          totalHours: record.hoursAbsence,
          subjects: includeSubject
            ? [{ subject: record.subject, subjectGroup: record.subjectGroup, teacher: subjectTeacher, percentageAbsence: record.percentageAbsence, ...totals, warnings, grade, gradeT2 }]
            : [],
          avbrudd: record.avbrudd,
          hasWarnings: includeSubject ? hasSubjectWarning : false,
          isAdult,
          programArea: matchedStudentInfo?.programArea,
          sidemalExemption: matchedStudentInfo?.sidemalExemption ?? false,
          kroppsovingExemption: matchedStudentInfo?.kroppsovingExemption ?? false,
          intakePoints: matchedStudentInfo?.intakePoints ?? null,
          hasTalentProgram: hasTalentProgramTag(record.class, matchedStudentInfo?.programArea),
        })
      } else {
        const summary = summaryMap.get(key)!
        const subjectKeys = subjectKeysBySummary.get(key)
        summary.maxPercentage = Math.max(summary.maxPercentage, record.percentageAbsence)
        summary.totalHours += record.hoursAbsence

        if (includeSubject) {
          if (!subjectKeys?.has(subjectDedupKey)) {
            summary.subjects.push({ subject: record.subject, subjectGroup: record.subjectGroup, teacher: subjectTeacher, percentageAbsence: record.percentageAbsence, ...totals, warnings, grade, gradeT2 })
            subjectKeys?.add(subjectDedupKey)
          }
          if (hasSubjectWarning) summary.hasWarnings = true
        }

        summary.avbrudd = summary.avbrudd || record.avbrudd
        if (!summary.isAdult && isAdult) summary.isAdult = true
        if (!summary.programArea && matchedStudentInfo?.programArea) {
          summary.programArea = matchedStudentInfo.programArea
          summary.sidemalExemption = matchedStudentInfo.sidemalExemption
          summary.kroppsovingExemption = matchedStudentInfo.kroppsovingExemption
          summary.intakePoints = matchedStudentInfo.intakePoints
          summary.hasTalentProgram = hasTalentProgramTag(record.class, matchedStudentInfo.programArea)
        }
      }
    })

    // Add Norwegian grade-only subjects from vurderinger even when fravær rows do not exist.
    const norskSupplements: Record<string, string> = {
      NOR1268: 'Norsk sidemål',
      NOR1269: 'Norsk muntlig',
    }

    summaryMap.forEach(summary => {
      const studentNorm = normalizeMatch(summary.navn)
      const studentRecords = classDataByStudent.get(studentNorm) ?? []
      const requiredCodes = Object.keys(norskSupplements)

      // Look up NOR1267 directly from raw absence data regardless of threshold filtering
      const nor1267RawRecord =
        studentRecords.find(r =>
          normalizeSubjectGroupKey(r.subjectGroup) === normalizeSubjectGroupKey('NOR1267')
        ) ??
        studentRecords.find(r =>
          normalizeMatch(r.subject).includes('norsk') &&
          normalizeMatch(r.subject).includes('hoved')
        )

      const norskHovedmalSource =
        summary.subjects.find(s => {
          const n = normalizeMatch(s.subject)
          return n.includes('norsk') && n.includes('hoved')
        }) ??
        summary.subjects.find(s => isNorskSubject(s.subject))

      const sourceAbsencePercentage = nor1267RawRecord?.percentageAbsence ?? norskHovedmalSource?.percentageAbsence ?? 0
      const sourceTotals: TotalAbsence = nor1267RawRecord
        ? totalAbsenceOf(nor1267RawRecord)
        : { totalPercentage: norskHovedmalSource?.totalPercentage, rPercentage: norskHovedmalSource?.rPercentage }
      const sourceFilterPercentage = filterPercentageOf(sourceAbsencePercentage, sourceTotals)
      const sourceSubjectName = nor1267RawRecord?.subject ?? norskHovedmalSource?.subject

      const sourceFravaerWarnings = (norskHovedmalSource?.warnings ?? []).filter(w =>
        w.warningType.toLowerCase().includes('frav')
      )

      requiredCodes.forEach(code => {
        const codeKey = normalizeSubjectGroupKey(code)
        const gradeKey = buildStudentSubjectKey(summary.navn, summary.className, code)
        const grade = gradeMap.get(gradeKey)
        const gradeT2ForCode = gradeMapT2.get(gradeKey)
        if (!grade && !gradeT2ForCode) return

        const gradesToCheck: (string | undefined)[] =
          gradeHalvaar === 'H1' ? [grade] :
          gradeHalvaar === 'H2' ? [gradeT2ForCode] :
          [grade, gradeT2ForCode]
        const matchesSelectedGrade = gradesToCheck.some(g => g !== undefined && lowGradeSet.has(g))
        const matchesFullRapportGrade = gradesToCheck.some(g => g !== undefined && effectiveLowGradeSet.has(g.toUpperCase()))

        let includeSubject = noFilter
        if (!noFilter && fullRapport) includeSubject = matchesFullRapportGrade
        else if (!noFilter && lowGradeFilter.length > 0) {
          includeSubject = filterLogic === 'og'
            ? matchesSelectedGrade && meetsThreshold(sourceFilterPercentage, threshold)
            : matchesSelectedGrade
        }
        if (!includeSubject) return

        const alreadyExists = summary.subjects.some(
          s => normalizeSubjectGroupKey(s.subjectGroup) === codeKey
        )
        if (alreadyExists) return

        const warningKey = `${studentNorm}::${codeKey}`
        const warnings = warningMap.get(warningKey) ?? []
        const teacher = subjectTeacherMap.get(gradeKey) ?? ''

        summary.subjects.push({
          subject: norskSupplements[code],
          subjectGroup: code,
          teacher,
          percentageAbsence: sourceAbsencePercentage,
          ...sourceTotals,
          warnings: sourceFravaerWarnings.length > 0 ? sourceFravaerWarnings : warnings,
          grade,
          gradeT2: gradeMapT2.get(gradeKey),
          inheritsFromSubject: sourceSubjectName,
        })

        if ((sourceFravaerWarnings.length > 0 ? sourceFravaerWarnings : warnings).length > 0) summary.hasWarnings = true
      })
    })

    return Array.from(summaryMap.values())
  }, [classData, warningLookup, gradeLookup, threshold, lowGradeFilter, filterLogic, fullRapport, fullRapportInclude2, noFilter, gradeHalvaar, studentInfoLookup, filterByTotalAbsence, includeRInTotal])

  const kontaktlaererByStudentKey = useMemo(() => {
    const explicitMap = new Map<string, string>()
    const teacherCountsByStudent = new Map<string, Map<string, number>>()

    classData.forEach(record => {
      const studentKey = `${record.class}::${normalizeMatch(record.navn)}`

      // Prefer explicit kontaktlærer field from absence file
      const kl = record.kontaktlaerer?.trim()
      if (kl && !explicitMap.has(studentKey)) {
        explicitMap.set(studentKey, kl)
      }

      // Build frequency map as fallback
      const teacher = record.teacher?.trim()
      if (!teacher) return
      if (!teacherCountsByStudent.has(studentKey)) {
        teacherCountsByStudent.set(studentKey, new Map<string, number>())
      }
      const counts = teacherCountsByStudent.get(studentKey)!
      counts.set(teacher, (counts.get(teacher) ?? 0) + 1)
    })

    const kontaktlaererMap = new Map<string, string>()
    teacherCountsByStudent.forEach((counts, studentKey) => {
      const kontaktlaerer = explicitMap.get(studentKey) ??
        Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Ukjent'
      kontaktlaererMap.set(studentKey, kontaktlaerer)
    })
    explicitMap.forEach((kl, studentKey) => {
      if (!kontaktlaererMap.has(studentKey)) kontaktlaererMap.set(studentKey, kl)
    })

    return kontaktlaererMap
  }, [classData])

  const atRiskStudents = useMemo(() => {
    const searchNorm = deferredStudentSearch.toLowerCase().trim()
    const searchWords = searchNorm ? searchNorm.split(/\s+/) : []
    const isMissingOverride = missingWarningsOnly
    const filtered: StudentAbsenceSummary[] = []

    studentSummaries.forEach(student => {
      if (student.subjects.length === 0) return

      if (
        (onlySidemalExemption || onlyKroppsovingExemption) &&
        !((onlySidemalExemption && student.sidemalExemption) || (onlyKroppsovingExemption && student.kroppsovingExemption))
      ) return

      if (!isMissingOverride && searchWords.length > 0 && !searchWords.every(w => student.navn.toLowerCase().includes(w))) {
        return
      }

      const studentKey = `${student.className}::${normalizeMatch(student.navn)}`
      const studentKontaktlaerer = kontaktlaererByStudentKey.get(studentKey) ?? ''
      if (!matchesTeacherNameSearch(studentKontaktlaerer, kontaktlaererSearch)) return

      const teacherFilteredSubjects = student.subjects.filter(subject =>
        matchesTeacherNameSearch(subject.teacher ?? '', faglaererSearch)
      )
      if (teacherFilteredSubjects.length === 0) return

      const studentWithTeacherFilteredSubjects =
        teacherFilteredSubjects.length === student.subjects.length
          ? student
          : { ...student, subjects: teacherFilteredSubjects }

      if (!isMissingOverride) {
        if (warnedOnVurdering) {
          const isVurdering = (wt: string) => { const l = wt.toLowerCase(); return l.includes('vurdering') || l.includes('grunnlag') }
          const fromDate = vurderingFromDate ? parseFlexibleDate(vurderingFromDate) : null
          const subjects = teacherFilteredSubjects.filter(sub => {
            const vurderingWarnings = sub.warnings.filter(w => isVurdering(w.warningType))
            if (vurderingWarnings.length === 0) return false
            if (!fromDate) return true
            return vurderingWarnings.some(w => {
              const d = parseFlexibleDate(w.sentDate)
              return d && d >= fromDate
            })
          })
          if (subjects.length === 0) return
          filtered.push({ ...studentWithTeacherFilteredSubjects, subjects })
          return
        }
        if (vurderingFromDate && !warnedOnVurdering) {
          const fromDate = parseFlexibleDate(vurderingFromDate)
          if (fromDate) {
            const subjects = teacherFilteredSubjects.filter(sub =>
              sub.warnings.some(w => {
                const d = parseFlexibleDate(w.sentDate)
                return d && d >= fromDate
              })
            )
            if (subjects.length === 0) return
            filtered.push({ ...studentWithTeacherFilteredSubjects, subjects })
            return
          }
        }
        filtered.push(studentWithTeacherFilteredSubjects)
        return
      }

      const subjects = teacherFilteredSubjects.filter(
        sub => sub.warnings.length === 0 && meetsThreshold(sub.percentageAbsence, threshold)
      )
      if (subjects.length === 0) return
      filtered.push({ ...studentWithTeacherFilteredSubjects, subjects })
    })

    if (warningCountFilterEnabled) {
      const minimumWarningCount = Math.max(0, Math.floor(warningCountThreshold))
      return filtered
        .filter(student => getStudentWarningCount(student, includeFravaerWarnings, includeGrunnlagWarnings) >= minimumWarningCount)
        .sort((a, b) => {
          if (sortByWarningCountDesc) {
            const warningDiff =
              getStudentWarningCount(b, includeFravaerWarnings, includeGrunnlagWarnings) -
              getStudentWarningCount(a, includeFravaerWarnings, includeGrunnlagWarnings)
            if (warningDiff !== 0) return warningDiff
          }
          const classCompare = a.className.localeCompare(b.className, 'nb-NO', { numeric: true })
          if (classCompare !== 0) return classCompare
          return a.navn.localeCompare(b.navn, 'nb-NO')
        })
    }

    return filtered.sort((a, b) => {
      const classCompare = a.className.localeCompare(b.className, 'nb-NO', { numeric: true })
      if (classCompare !== 0) return classCompare
      return a.navn.localeCompare(b.navn, 'nb-NO')
    })
  }, [
    studentSummaries,
    deferredStudentSearch,
    missingWarningsOnly,
    warnedOnVurdering,
    vurderingFromDate,
    threshold,
    kontaktlaererByStudentKey,
    kontaktlaererSearch,
    faglaererSearch,
    warningCountFilterEnabled,
    warningCountThreshold,
    sortByWarningCountDesc,
    includeFravaerWarnings,
    includeGrunnlagWarnings,
    onlySidemalExemption,
    onlyKroppsovingExemption,
  ])

  const getKontaktlaererForStudent = (student: StudentAbsenceSummary) => {
    const key = `${student.className}::${normalizeMatch(student.navn)}`
    return kontaktlaererByStudentKey.get(key) ?? 'Ukjent'
  }

  useEffect(() => {
    onVisibleCountChange?.(atRiskStudents.length)
  }, [atRiskStudents.length, onVisibleCountChange])

  // `scope` narrows the PDF to one person's classes (Rolle filter); without it the whole list is exported.
  // With `collect`, the PDF is returned instead of downloaded so several can be zipped together.
  const generatePDF = async (
    layout: 'combined' | 'per-student' = 'combined',
    scope?: { students: StudentAbsenceSummary[]; classes: string[]; title: string; fileLabel: string; collect?: boolean }
  ): Promise<{ blob: Blob; fileName: string } | null> => {
    const students = scope?.students ?? atRiskStudents
    const classes = scope?.classes ?? selectedClasses
    const { jsPDF } = await loadJsPdf()
    const doc = new jsPDF({ unit: 'mm', format: 'a4' })
    const pageW = 210
    const pageH = 297
    const marginX = 14
    const usableW = pageW - marginX * 2
    let y = 14

    // helpers
    const chip = (
      text: string,
      x: number,
      baseY: number,
      bg: [number, number, number],
      fg: [number, number, number],
      bold = false,
      fs = 7.5
    ): number => {
      doc.setFontSize(fs)
      doc.setFont('helvetica', bold ? 'bold' : 'normal')
      const tw = doc.getTextWidth(text)
      const w = tw + 4
      const h = 4.5
      doc.setFillColor(...bg)
      doc.roundedRect(x, baseY - 3.2, w, h, 0.8, 0.8, 'F')
      doc.setTextColor(...fg)
      doc.text(text, x + 2, baseY)
      return w + 2 // step
    }

    const checkPageBreak = (needed: number) => {
      if (y + needed > pageH - 14) { doc.addPage(); y = 14 }
    }

    // Page header
    doc.setFillColor(2, 132, 199)
    doc.rect(0, 0, pageW, 18, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(13)
    doc.setTextColor(255, 255, 255)
    doc.text(scope ? `Oppfølging - ${scope.title}` : 'Oppfølging - Elever', marginX, 11)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.text(
      `Klasser: ${classes.join(', ')}   |   Grense: ${threshold.toFixed(1)}%   |   ${students.length} elever   |   ${new Date().toLocaleDateString('nb-NO')}`,
      marginX, 16
    )
    y = 24
    doc.setTextColor(0, 0, 0)

    students.forEach((student, index) => {
      if (layout === 'per-student' && index > 0) {
        doc.addPage()
        y = 24
      }

      const kontaktlaerer = getKontaktlaererForStudent(student)
      // Calculate card height: name row + per-subject rows
      const rowsPerSubject = student.subjects.map(s => {
        const teacher = resolveTeacher(s.subject, s.teacher ?? '').trim()
        const warningRows = groupWarnings(s.warnings).length
        const noWarningRow = s.warnings.length === 0 && s.percentageAbsence >= 5 ? 1 : 0
        return 1 + (teacher ? 1 : 0) + warningRows + noWarningRow
      })
      const totalSubjectRows = rowsPerSubject.reduce((a, b) => a + b, 0)
      const cardHeight = 15 + totalSubjectRows * 5 + 2

      checkPageBreak(cardHeight + 3)

      const cardY = y
      const isAvbrudd = student.avbrudd

      // Card background + left stripe
      if (isAvbrudd) {
        doc.setFillColor(255, 251, 235)
      } else {
        doc.setFillColor(255, 255, 255)
      }
      doc.rect(marginX, cardY, usableW, cardHeight, 'F')
      if (isAvbrudd) {
        doc.setFillColor(245, 158, 11)
      } else {
        doc.setFillColor(239, 68, 68)
      }
      doc.rect(marginX, cardY, 2.5, cardHeight, 'F')
      doc.setDrawColor(226, 232, 240)
      doc.setLineWidth(0.2)
      doc.rect(marginX, cardY, usableW, cardHeight)

      // --- Name row ---
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(10)
      doc.setTextColor(isAvbrudd ? 71 : 15, isAvbrudd ? 85 : 23, isAvbrudd ? 105 : 42)
      doc.text(student.navn, marginX + 5, cardY + 6.5)

      // Measure with the same font settings used for the rendered name
      let bx = marginX + 5 + doc.getTextWidth(student.navn) + 3
      const bY = cardY + 6.5

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(7)
      doc.setTextColor(100, 116, 139)
      doc.text(`Kontaktlærer: ${kontaktlaerer}`, marginX + 5, cardY + 10.5)

      // Class chip (slate)
      bx += chip(student.className, bx, bY, [241, 245, 249], [71, 85, 105])

      // T talent program chip
      if (student.hasTalentProgram) {
        bx += chip('T', bx, bY, [224, 242, 254], [3, 105, 161], true)
      }

      // Warnings chip
      const warningBreakdown = student.subjects.reduce(
        (acc, s) => {
          s.warnings.forEach(w => {
            const t = w.warningType.toLowerCase()
            if (t.includes('frav')) acc.f++
            else if (t.includes('vurdering') || t.includes('grunnlag')) acc.g++
            else acc.o++
          })
          return acc
        },
        { f: 0, g: 0, o: 0 }
      )
      const wTotal = warningBreakdown.f + warningBreakdown.g + warningBreakdown.o
      const wLabel = wTotal > 0
        ? `Varsler: ${wTotal} (${warningBreakdown.f}+${warningBreakdown.g}${warningBreakdown.o > 0 ? '+' + warningBreakdown.o : ''})`
        : 'Varsler funnet: 0'
      bx += chip(wLabel, bx, bY,
        wTotal > 0 ? [254, 226, 226] : [241, 245, 249],
        wTotal > 0 ? [185, 28, 28] : [100, 116, 139]
      )

      // 18+ chip
      if (student.isAdult) {
        bx += chip('18+', bx, bY, [237, 233, 254], [109, 40, 217], true)
      }

      // Avbrudd chip
      if (isAvbrudd) {
        bx += chip('Avbrudd', bx, bY, [254, 215, 170], [120, 53, 15])
      }

      // Fritak sidemål chip
      if (student.sidemalExemption) {
        bx += chip('Fritak sidemål', bx, bY, [209, 250, 229], [6, 95, 70], true)
      }

      // Intake points chip
      {
        const intake = formatIntakePoints(student.intakePoints)
        if (intake.empty) {
          chip('•', bx, bY, [22, 163, 74], [255, 255, 255], true)
        } else {
          const intakeBg: [number, number, number] = intake.tone === 'green' ? [220, 252, 231] : [241, 245, 249]
          const intakeFg: [number, number, number] = intake.tone === 'green' ? [22, 101, 52] : [71, 85, 105]
          chip(intake.label, bx, bY, intakeBg, intakeFg, true)
        }
      }

      // --- Subject rows ---
      let subY = cardY + 16
      student.subjects.forEach(subjectEntry => {
        const pct = subjectEntry.percentageAbsence
        const isHighRisk = pct > 10
        const isMedRisk = pct >= 5

        // Subject name — grey chip (matches app)
        doc.setFontSize(8.5)
        doc.setFont('helvetica', 'normal')
        const subjectTw = doc.getTextWidth(subjectEntry.subject)
        const subjectChipW = subjectTw + 4
        doc.setFillColor(241, 245, 249)   // slate-100
        doc.roundedRect(marginX + 5, subY - 3.5, subjectChipW, 5, 0.8, 0.8, 'F')
        doc.setTextColor(55, 65, 81)       // slate-700
        doc.text(subjectEntry.subject, marginX + 7, subY)

        // Percentage chip — red >10%, amber ≥5%, slate otherwise
        const pctLabel = `${pct.toFixed(1)}%`
        doc.setFontSize(7.5)
        const pctX = marginX + 5 + subjectChipW + 2
        let subjectRowX = pctX
        if (isHighRisk) {
          subjectRowX += chip(pctLabel, pctX, subY, [254, 226, 226], [185, 28, 28])
        } else if (isMedRisk) {
          subjectRowX += chip(pctLabel, pctX, subY, [254, 243, 199], [180, 83, 9])
        } else {
          subjectRowX += chip(pctLabel, pctX, subY, [241, 245, 249], [100, 116, 139])
        }

        // Grade chips — orange for IV/1/2, slate for other grades
        if (subjectEntry.grade) {
          const isLow = ['iv', '1', '2'].includes(subjectEntry.grade.toLowerCase())
          subjectRowX += chip(`Karakter T1: ${subjectEntry.grade}`, subjectRowX, subY, isLow ? [253, 186, 116] : [241, 245, 249], isLow ? [154, 52, 18] : [100, 116, 139], true, 7.5)
        }
        if (subjectEntry.gradeT2) {
          const isLow = ['iv', '1', '2'].includes(subjectEntry.gradeT2.toLowerCase())
          subjectRowX += chip(`Karakter T2: ${subjectEntry.gradeT2}`, subjectRowX, subY, isLow ? [253, 186, 116] : [241, 245, 249], isLow ? [154, 52, 18] : [100, 116, 139], true, 7.5)
        }

        // Fritak sidemål chip per subject
        if (student.sidemalExemption && isNorskSubject(subjectEntry.subject)) {
          subjectRowX += chip('Fritak sidemål', subjectRowX, subY, [209, 250, 229], [6, 95, 70], true, 7.5)
        }
        if (showsKroppsovingExemption(subjectEntry.subject, student.kroppsovingExemption)) {
          chip(KROPPSOVING_EXEMPTION_TAG, subjectRowX, subY, [209, 250, 229], [6, 95, 70], true, 7.5)
        }

        subY += 5

        // Teacher line
        const resolvedTeacher = resolveTeacher(subjectEntry.subject, subjectEntry.teacher ?? '').trim()
        if (resolvedTeacher) {
          doc.setFontSize(7)
          doc.setFont('helvetica', 'italic')
          doc.setTextColor(148, 163, 184)  // slate-400
          doc.text(`Lærer: ${resolvedTeacher}`, marginX + 10, subY)
          subY += 4.5
        }

        // Warning lines
        const grouped = groupWarnings(subjectEntry.warnings)
        grouped.forEach(([label, entries]) => {
          doc.setFontSize(7.5)
          doc.setFont('helvetica', 'bold')
          doc.setTextColor(71, 85, 105)
          doc.text(`${label}:`, marginX + 10, subY)
          doc.setFont('helvetica', 'normal')
          doc.setTextColor(100, 116, 139)
          doc.text(` ${entries.map(e => e.display).join(', ')}`, marginX + 10 + doc.getTextWidth(`${label}:`), subY)
          subY += 4.5
        })

        // "No warning" line
        if (subjectEntry.warnings.length === 0 && pct >= 5) {
          doc.setFontSize(7)
          doc.setFont('helvetica', 'italic')
          doc.setTextColor(148, 163, 184)
          doc.text('Ingen varsel funnet for dette faget', marginX + 10, subY)
          subY += 4.5
        }
      })

      y = cardY + cardHeight + 3
    })

    const fileName = scope
      ? `oppfolging_${sanitizeFilenamePart(scope.fileLabel)}_${todayDdMmYyyy()}.pdf`
      : `oppfolging_${selectedClasses.join('-')}_${todayDdMmYyyy()}.pdf`
    if (scope?.collect) return { blob: doc.output('blob'), fileName }
    doc.save(fileName)
    return null
  }

  const generateOppfolgingsarkForUtvalg = async () => {
    if (atRiskStudents.length === 0) return

    const {
      BorderStyle,
      Document,
      HeadingLevel,
      Packer,
      Paragraph,
      Table,
      TableCell,
      TableRow,
      TextRun,
      WidthType,
    } = await loadDocx()

    const children: Array<any> = []

    atRiskStudents.forEach((student, index) => {
      const { allSubjectEntries, kontaktlaerer, studentInfo } = getAllSubjectEntries(student)
      const radgiver = ownerForClassByRole(student.className, 'Rådgiver')
      const displayClassName = getDisplayClassName(student.className, studentInfo?.programArea)

      children.push(
        new Paragraph({
          text: 'Oppfølgingsark',
          heading: HeadingLevel.HEADING_1,
          pageBreakBefore: index > 0,
        }),
        new Paragraph({ children: [new TextRun({ text: `Elev: ${student.navn}` })] }),
        new Paragraph({ children: [new TextRun({ text: `Klasse: ${displayClassName}` })] }),
        new Paragraph({ children: [new TextRun({ text: `Kontaktlærer: ${kontaktlaerer}` })] }),
        new Paragraph({ children: [new TextRun({ text: `Rådgiver: ${radgiver}` })] }),
        new Paragraph({ text: '' }),
      )

      allSubjectEntries.forEach(subjectEntry => {
        const resolvedTeacher = resolveTeacher(subjectEntry.subject, subjectEntry.teacher)
        const teacherText = resolvedTeacher ? ` (Lærer: ${resolvedTeacher})` : ''
        const sidemalText = subjectEntry.showSidemalExemption && isNorskSubject(subjectEntry.subject)
          ? '   |   Fritak sidemål'
          : ''
        const gradeText = `T1: ${subjectEntry.grade ?? '-'}${subjectEntry.gradeT2 ? `   |   T2: ${subjectEntry.gradeT2}` : ''}`
        const infoText = `Fravær: ${subjectEntry.percentageAbsence.toFixed(1)}%   |   Karakter: ${gradeText}   |   Varsler: ${subjectEntry.warningCount}${sidemalText}`
        const warningText = `Varselbrev sendt: ${formatWarningSummary(subjectEntry.warnings)}`

        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: [
                  new TableCell({
                    borders: {
                      top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                      bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                      left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                      right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                    },
                    children: [
                      new Paragraph({ children: [new TextRun({ text: `${subjectWithExemptionTag(subjectEntry.subject, subjectEntry.showKroppsovingExemption)}${teacherText}`, bold: true })] }),
                      new Paragraph({ text: infoText }),
                      new Paragraph({ text: warningText }),
                      new Paragraph({ text: '' }),
                      new Paragraph({ text: '' }),
                      new Paragraph({ text: '' }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        )
      })

      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                    bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                    left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                    right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                  },
                  children: [
                    new Paragraph({ children: [new TextRun({ text: 'Andre notater', bold: true })] }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ text: '' }),
                  ],
                }),
              ],
            }),
          ],
        }),
      )
    })

    const doc = new Document({
      styles: {
        default: {
          document: {
            run: { font: 'Calibri' },
          },
        },
      },
      sections: [{ children }],
    })

    const blob = await Packer.toBlob(doc)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `oppfolgingsark_utvalg_${todayDdMmYyyy()}.docx`
    a.click()
    URL.revokeObjectURL(url)
  }

  const generateMissingWarningsDocx = async (mode: 'detailed' | 'summary' = 'detailed') => {
    if (!missingWarningsOnly) return

    const {
      Document,
      HeadingLevel,
      Packer,
      Paragraph,
      TextRun,
    } = await loadDocx()

    type MissingWarningEntry = {
      teacher: string
      subject: string
      subjectGroup: string
      studentName: string
      percentageAbsence: number
      grunnlagWarningDate: string | null
    }

    const selectedClassSet = new Set(selectedClasses)
    const warningMap = new Map<string, Array<{ warningType: string; sentDate: string }>>()

    data.warnings.forEach(w => {
      const key = buildStudentSubjectKey(w.navn, w.class, w.subjectGroup)
      if (!warningMap.has(key)) warningMap.set(key, [])
      warningMap.get(key)!.push({ warningType: w.warningType, sentDate: w.sentDate })
    })

    // Build subject teacher lookup from grades/vurderinger file (student+subjectGroup -> faglærer)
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
        const studentNorm = normalizeMatch(record.navn)
        const subjectGroupNorm = normalizeSubjectGroupKey(record.subjectGroup)
        const warningKey = buildStudentSubjectKey(record.navn, record.class, record.subjectGroup)
        const warnings = warningMap.get(warningKey) ?? []

        const hasFravaerWarning = warnings.some(w => w.warningType.toLowerCase().includes('frav'))
        if (hasFravaerWarning) return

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
        const gradeTeacher = gradeTeacherMap.get(buildStudentSubjectKey(record.navn, record.class, record.subjectGroup))
        const resolvedTeacher = resolveTeacher(record.subject, gradeTeacher ?? record.teacher ?? '').trim() || 'Ukjent'

        const dedupKey = `${studentNorm}::${subjectGroupNorm}::${normalizeMatch(resolvedTeacher)}`

        const nextEntry: MissingWarningEntry = {
          teacher: resolvedTeacher,
          subject: record.subject,
          subjectGroup: record.subjectGroup,
          studentName: record.navn,
          percentageAbsence: record.percentageAbsence,
          grunnlagWarningDate: latestGrunnlagWarningDate,
        }

        const existing = dedupedEntries.get(dedupKey)
        if (!existing || nextEntry.percentageAbsence > existing.percentageAbsence) {
          dedupedEntries.set(dedupKey, nextEntry)
        }
      })

    const entries = Array.from(dedupedEntries.values())
    if (entries.length === 0) return

    const entriesByTeacher = new Map<string, MissingWarningEntry[]>()
    entries.forEach(entry => {
      if (!entriesByTeacher.has(entry.teacher)) entriesByTeacher.set(entry.teacher, [])
      entriesByTeacher.get(entry.teacher)!.push(entry)
    })

    const thresholdText = `${threshold.toFixed(1).replace('.', ',')}%`
    const reportPerDate = (() => {
      const raw = (data.warningFileCreatedDate ?? '').trim()
      const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!m) return null
      const d = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10))
      if (isNaN(d.getTime())) return null
      const day = String(d.getDate()).padStart(2, '0')
      const month = String(d.getMonth() + 1).padStart(2, '0')
      const year = d.getFullYear()
      return `${day}.${month}.${year}`
    })()
    const perDateText = reportPerDate ? ` per ${reportPerDate}` : ''
    const teacherNames = Array.from(entriesByTeacher.keys()).sort((a, b) => a.localeCompare(b, 'nb-NO'))
    const children: Array<any> = []

    teacherNames.forEach((teacher, index) => {
      const teacherFirstName = teacher.trim().split(/\s+/)[0] || teacher
      const teacherEntries = entriesByTeacher.get(teacher) ?? []
      const subjectsMap = new Map<string, MissingWarningEntry[]>()

      teacherEntries.forEach(entry => {
        const subjectKey = `${entry.subject}::${entry.subjectGroup}`
        if (!subjectsMap.has(subjectKey)) subjectsMap.set(subjectKey, [])
        subjectsMap.get(subjectKey)!.push(entry)
      })

      const sortedSubjects = Array.from(subjectsMap.entries()).sort(([a], [b]) => {
        const [subjectA, groupA] = a.split('::')
        const [subjectB, groupB] = b.split('::')
        const subjectCompare = subjectA.localeCompare(subjectB, 'nb-NO')
        if (subjectCompare !== 0) return subjectCompare
        return groupA.localeCompare(groupB, 'nb-NO')
      })

      children.push(
        new Paragraph({
          text: 'Melding om manglende varselbrev',
          heading: HeadingLevel.HEADING_1,
          pageBreakBefore: index > 0,
        }),
        new Paragraph({ children: [new TextRun({ text: `Fraværsgrense: ${thresholdText}` })] }),
        new Paragraph({ children: [new TextRun({ text: `Lærer: ${teacher}` })] }),
        new Paragraph({ text: '' }),
        new Paragraph({
          children: [
            new TextRun({ text: `Hei ${teacherFirstName},` }),
          ],
        }),
        new Paragraph({
          children: [
            new TextRun({
              text: `Vi har gjennomført en rutinesjekk av manglende varselbrev${perDateText}. Følgende fag/elever mangler varsler. Vi ber om at det sendes varsel til elever med fravær over ${thresholdText}.`,
            }),
          ],
        }),
        new Paragraph({
          children: [
            new TextRun({
              text: 'I enkelte tilfeller kan det være etter avtale at varsel ikke er sendt. Sjekk med elevens trinnleder for å avklare hva som skal gjøres.',
            }),
          ],
        }),
        ...(mode === 'detailed'
          ? [
            new Paragraph({
              children: [
                new TextRun({
                  text: 'Vi informerer også om eventuelle utsendte varsler på manglende vurderingsgrunnlag. Dette er kun til orientering. Det er faglærer som vurderer om det er behov for å sende varsel om manglende vurderingsgrunnlag.',
                }),
              ],
            }),
          ]
          : []),
        new Paragraph({ text: '' }),
      )

      sortedSubjects.forEach(([subjectKey, subjectEntries]) => {
        const [subjectName, subjectGroup] = subjectKey.split('::')
        const sortedEntries = [...subjectEntries].sort((a, b) => a.studentName.localeCompare(b.studentName, 'nb-NO'))

        children.push(
          new Paragraph({
            children: [new TextRun({ text: `${subjectName} (${subjectGroup})`, bold: true })],
          }),
        )

        if (mode === 'detailed') {
          sortedEntries.forEach(entry => {
            const pctText = `${entry.percentageAbsence.toFixed(1).replace('.', ',')}%`
            const grunnlagText = entry.grunnlagWarningDate
              ? `Det har blitt sendt varsel på manglende grunnlag ${entry.grunnlagWarningDate}.`
              : 'Det er heller ikke sendt varsel på manglende vurderingsgrunnlag.'

            children.push(
              new Paragraph({
                bullet: { level: 0 },
                children: [new TextRun({ text: `${entry.studentName} - ${pctText}` })],
              }),
              new Paragraph({
                indent: { left: 720 },
                children: [new TextRun({ text: grunnlagText })],
              }),
            )
          })
        } else {
          const percentages = sortedEntries.map(entry => entry.percentageAbsence)
          const minPct = Math.min(...percentages)
          const maxPct = Math.max(...percentages)
          const minPctText = `${minPct.toFixed(1).replace('.', ',')}%`
          const maxPctText = `${maxPct.toFixed(1).replace('.', ',')}%`
          const studentCount = sortedEntries.length

          children.push(
            new Paragraph({
              bullet: { level: 0 },
              children: [new TextRun({ text: `${studentCount} elever - fravær fra ${minPctText} til ${maxPctText}` })],
            }),
          )
        }

        children.push(new Paragraph({ text: '' }))
      })
    })

    const doc = new Document({
      styles: {
        default: {
          document: {
            run: { font: 'Calibri' },
          },
        },
      },
      sections: [{ children }],
    })

    const blob = await Packer.toBlob(doc)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `manglende_varsler_${mode === 'summary' ? 'oppsummert' : 'detaljert'}_${todayDdMmYyyy()}.docx`
    a.click()
    URL.revokeObjectURL(url)
  }

  const generateExcelOversikt = async () => {
    const ExcelJS = await loadExcelJs()
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Excelliste')

    // Trinnleder dropdown
    const trinnlederMapping = presetRoleMappings['Trinnleder'] ?? {}
    const trinnlederNames = Object.keys(trinnlederMapping).sort((a, b) => a.localeCompare(b, 'nb-NO'))
    const trinnlederListStr = trinnlederNames.length > 0 ? `"${trinnlederNames.join(',')}"` : '"Ukjent"'

    const headers = [
      'Elevnavn',
      'Klasse',
      'Kontaktlærer',
      'Fag',
      'Faglærer',
      'Fravær %',
      'Varslet fravær?',
      'Varsler fravær',
      'Varslet grunnlag?',
      'Varsler grunnlag',
      'Karakter T1',
      'Fare for IV',
      'Fare for 1',
      'Oppfølgingsansv.',
      'Kommentar trinnleder',
      'Bestått',
    ]

    const headerRow = sheet.addRow(headers)
    headerRow.height = 28
    headerRow.eachCell(cell => {
      cell.font = { bold: true, size: 10, name: 'Calibri', color: { argb: 'FFFFFFFF' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } }
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD0D5DD' } },
        bottom: { style: 'thin', color: { argb: 'FFD0D5DD' } },
        left: { style: 'thin', color: { argb: 'FFD0D5DD' } },
        right: { style: 'thin', color: { argb: 'FFD0D5DD' } },
      }
    })

    sheet.getColumn(1).width = 30  // Elevnavn
    sheet.getColumn(2).width = 10  // Klasse
    sheet.getColumn(3).width = 26  // Kontaktlærer
    sheet.getColumn(4).width = 28  // Fag
    sheet.getColumn(5).width = 26  // Faglærer
    sheet.getColumn(6).width = 12  // Fravær %
    sheet.getColumn(7).width = 16  // Varslet fravær?
    sheet.getColumn(8).width = 22  // Varsler fravær datoer
    sheet.getColumn(9).width = 18  // Varslet grunnlag?
    sheet.getColumn(10).width = 22 // Varsler grunnlag datoer
    sheet.getColumn(11).width = 14 // Karakter T1
    sheet.getColumn(12).width = 12 // Fare for IV
    sheet.getColumn(13).width = 12 // Fare for 1
    sheet.getColumn(14).width = 22 // Oppfølgingsansv.
    sheet.getColumn(15).width = 38 // Kommentar trinnleder
    sheet.getColumn(16).width = 12 // Bestått

    let rowIndex = 2
    atRiskStudents.forEach(student => {
      const kontaktlaerer = getKontaktlaererForStudent(student)
      student.subjects.forEach(sub => {
        const teacher = resolveTeacher(sub.subject, sub.teacher ?? '').trim()
        const fravaerVarsler = sub.warnings
          .filter(w => w.warningType.toLowerCase().includes('frav'))
          .map(w => w.sentDate)
          .join(', ')
        const grunnlagVarsler = sub.warnings
          .filter(w => { const l = w.warningType.toLowerCase(); return l.includes('vurdering') || l.includes('grunnlag') })
          .map(w => w.sentDate)
          .join(', ')
        const gradeKey = buildStudentSubjectKey(student.navn, student.className, sub.subjectGroup)
        const grade = gradeLookup.gradeMap.get(gradeKey) ?? ''

        const dataRow = sheet.addRow([
          student.navn,
          student.className,
          kontaktlaerer,
          subjectWithExemptionTag(sub.subject, student.kroppsovingExemption),
          teacher,
          sub.percentageAbsence,
          fravaerVarsler ? 'Ja' : 'Nei',
          fravaerVarsler,
          grunnlagVarsler ? 'Ja' : 'Nei',
          grunnlagVarsler,
          grade,
          '', // Fare for IV
          '', // Fare for 1
          '', // Oppfølgingsansv.
          '', // Kommentar trinnleder
          '', // Bestått
        ])
        dataRow.height = 18
        dataRow.eachCell(cell => {
          cell.font = { size: 10, name: 'Calibri' }
          cell.alignment = { vertical: 'middle' }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          }
        })
        // Format absence % cell
        const absCell = sheet.getCell(rowIndex, 6)
        absCell.numFmt = '0.0"%"'
        // Color Ja/Nei cells
        const fravaerJaNei = sheet.getCell(rowIndex, 7)
        fravaerJaNei.font = { size: 10, name: 'Calibri', bold: true, color: { argb: fravaerVarsler ? 'FF166534' : 'FF991B1B' } }
        const grunnlagJaNei = sheet.getCell(rowIndex, 9)
        grunnlagJaNei.font = { size: 10, name: 'Calibri', bold: true, color: { argb: grunnlagVarsler ? 'FF166534' : 'FF991B1B' } }
        if (sub.percentageAbsence >= 15) {
          absCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } }
          absCell.font = { size: 10, name: 'Calibri', color: { argb: 'FF9C0006' } }
        } else if (sub.percentageAbsence >= DEFAULT_ABSENCE_THRESHOLD) {
          absCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }
          absCell.font = { size: 10, name: 'Calibri', color: { argb: 'FF7F6003' } }
        }
        // Dropdowns for Fare for IV, Fare for 1, Oppfølgingsansv.
        sheet.getCell(rowIndex, 12).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Ja,Nei"'] }
        sheet.getCell(rowIndex, 13).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Ja,Nei"'] }
        sheet.getCell(rowIndex, 16).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Ja,Nei"'] }
        if (trinnlederNames.length > 0) {
          sheet.getCell(rowIndex, 14).dataValidation = { type: 'list', allowBlank: true, formulae: [trinnlederListStr] }
        }
        // Alternate row shading
        if (rowIndex % 2 === 0) {
          dataRow.eachCell((cell, colNumber) => {
            if (colNumber !== 6 || sub.percentageAbsence < DEFAULT_ABSENCE_THRESHOLD) {
              if (!cell.fill || (cell.fill as {type: string}).type === 'pattern' && (cell.fill as {fgColor?: {argb?: string}}).fgColor?.argb === 'FFFFFFFF') {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } }
              }
            }
          })
        }
        rowIndex++
      })
    })

    sheet.views = [{ state: 'frozen', ySplit: 1 }]
    sheet.autoFilter = { from: 'A1', to: `P${rowIndex - 1}` }

    const lastRow = rowIndex - 1
    const fullRange = `A2:P${lastRow}`
    // Orange if Fare for IV or Fare for 1 is Ja
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [{
        type: 'expression',
        formulae: ['OR($L2="Ja",$M2="Ja")'],
        priority: 2,
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFCE4D6' } },
          font: { color: { argb: 'FF833C0B' } },
        },
      }],
    })
    // Green if Bestått is Ja (overrides orange)
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [{
        type: 'expression',
        formulae: ['$P2="Ja"'],
        priority: 1,
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFC6EFCE' } },
          font: { color: { argb: 'FF006100' } },
        },
      }],
    })
    // Red if Bestått is Nei (overrides orange)
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [{
        type: 'expression',
        formulae: ['$P2="Nei"'],
        priority: 1,
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } },
          font: { color: { argb: 'FF9C0006' } },
        },
      }],
    })

    const buffer = await workbook.xlsx.writeBuffer()
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `excelliste_${selectedClasses.join('-')}_${todayDdMmYyyy()}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
  }

  const generateOppfolgingsoversikt = async (mode: 'mal' | 'populated') => {
    const ExcelJS = await loadExcelJs()
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Oppfølgingsoversikt')

    // Build trinnleder list from presets
    const trinnlederMapping = presetRoleMappings['Trinnleder'] ?? {}
    const trinnlederNames = Object.keys(trinnlederMapping).sort((a, b) => a.localeCompare(b, 'nb-NO'))
    const trinnlederListStr = trinnlederNames.length > 0 ? `"${trinnlederNames.join(',')}"` : '"Ukjent"'

    // Headers
    const headers = [
      'Elevnavn',
      'Klasse',
      'Fag',
      'Lærer',
      'Får standpunkt\n/ IV / Stryk',
      'Fare for IV',
      'Fare for 1',
      'Varsel OK?',
      'Oppfølgingsansv.',
      'Kommentar trinnleder\n(eks. når neste vurdering skal være)',
    ]

    const headerRow = sheet.addRow(headers)
    headerRow.height = 36
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, size: 10, name: 'Calibri' }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } }
      cell.font = { bold: true, size: 10, name: 'Calibri', color: { argb: 'FFFFFFFF' } }
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD0D5DD' } },
        bottom: { style: 'thin', color: { argb: 'FFD0D5DD' } },
        left: { style: 'thin', color: { argb: 'FFD0D5DD' } },
        right: { style: 'thin', color: { argb: 'FFD0D5DD' } },
      }
    })

    // Column widths
    sheet.getColumn(1).width = 32  // Elevnavn
    sheet.getColumn(2).width = 10  // Klasse
    sheet.getColumn(3).width = 28  // Fag
    sheet.getColumn(4).width = 26  // Lærer
    sheet.getColumn(5).width = 18  // Får standpunkt / IV / Stryk
    sheet.getColumn(6).width = 12  // Fare for IV
    sheet.getColumn(7).width = 12  // Fare for 1
    sheet.getColumn(8).width = 12  // Varsel OK?
    sheet.getColumn(9).width = 20  // Oppfølgingsansv.
    sheet.getColumn(10).width = 36 // Kommentar

    // Build populated rows from filtered students when mode === 'populated'
    const populatedRows: Array<[string, string, string, string, string, string, string, string, string, string]> = []
    if (mode === 'populated') {
      atRiskStudents.forEach(student => {
        student.subjects.forEach(sub => {
          const teacher = resolveTeacher(sub.subject, sub.teacher ?? '').trim()
          const varselInfo = sub.warnings.length > 0 ? formatWarningSummary(sub.warnings) : ''
          populatedRows.push([student.navn, student.className, subjectWithExemptionTag(sub.subject, student.kroppsovingExemption), teacher, '', '', '', varselInfo ? 'Ja' : '', '', ''])
        })
      })
    }

    const blankCount = Math.max(0, 300 - populatedRows.length)
    const templateRowCount = populatedRows.length + blankCount
    const standpunktCol = 5  // E
    const fareIVCol = 6      // F
    const fare1Col = 7       // G
    const varselCol = 8      // H
    const oppfolgCol = 9     // I

    for (let i = 0; i < templateRowCount; i++) {
      const dataRowNum = i + 2
      const rowData = i < populatedRows.length
        ? populatedRows[i]
        : ['', '', '', '', '', '', '', '', '', '']
      const excelRow = sheet.addRow(rowData)

      excelRow.eachCell((cell) => {
        cell.font = { size: 10, name: 'Calibri' }
        cell.alignment = { vertical: 'middle', wrapText: false }
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFD0D5DD' } },
          bottom: { style: 'thin', color: { argb: 'FFD0D5DD' } },
          left: { style: 'thin', color: { argb: 'FFD0D5DD' } },
          right: { style: 'thin', color: { argb: 'FFD0D5DD' } },
        }
      })

      // Data validation: Får standpunkt / IV / Stryk
      sheet.getCell(dataRowNum, standpunktCol).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"Får standpunkt,IV,Stryk"'],
        showErrorMessage: true,
        errorTitle: 'Ugyldig valg',
        error: 'Velg Får standpunkt, IV eller Stryk',
      }

      // Data validation: Fare for IV
      sheet.getCell(dataRowNum, fareIVCol).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"Ja,Nei"'],
        showErrorMessage: true,
      }

      // Data validation: Fare for 1
      sheet.getCell(dataRowNum, fare1Col).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"Ja,Nei"'],
        showErrorMessage: true,
      }

      // Data validation: Varsel OK?
      sheet.getCell(dataRowNum, varselCol).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"Ja,Nei,Sendt"'],
        showErrorMessage: true,
      }

      // Data validation: Oppfølgingsansv.
      if (trinnlederNames.length > 0) {
        sheet.getCell(dataRowNum, oppfolgCol).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [trinnlederListStr],
          showErrorMessage: true,
        }
      }
    }

    // Conditional formatting
    const lastDataRow = templateRowCount + 1
    const fullRange = `A2:J${lastDataRow}`

    // Fare for IV = Ja → light yellow (lowest priority)
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [
        {
          type: 'expression',
          formulae: ['$F2="Ja"'],
          priority: 5,
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFF2CC' } },
            font: { color: { argb: 'FF7F6003' } },
          },
        },
      ],
    })

    // Fare for 1 = Ja → orange
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [
        {
          type: 'expression',
          formulae: ['$G2="Ja"'],
          priority: 4,
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFCE4D6' } },
            font: { color: { argb: 'FF833C0B' } },
          },
        },
      ],
    })

    // Fare for IV = Ja + Varsel OK = Ja → orange
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [
        {
          type: 'expression',
          formulae: ['($F2="Ja")*($H2="Ja")'],
          priority: 3,
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFCE4D6' } },
            font: { color: { argb: 'FF833C0B' } },
          },
        },
      ],
    })

    // IV (without Sendt) → red
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [
        {
          type: 'expression',
          formulae: ['$E2="IV"'],
          priority: 6,
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } },
            font: { color: { argb: 'FF9C0006' } },
          },
        },
      ],
    })

    // Stryk → dark red
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [
        {
          type: 'expression',
          formulae: ['$E2="Stryk"'],
          priority: 2,
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } },
            font: { color: { argb: 'FF660000' } },
          },
        },
      ],
    })

    // Får standpunkt → green (highest priority)
    sheet.addConditionalFormatting({
      ref: fullRange,
      rules: [
        {
          type: 'expression',
          formulae: ['$E2="Får standpunkt"'],
          priority: 1,
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFC6EFCE' } },
            font: { color: { argb: 'FF006100' } },
          },
        },
      ],
    })

    // Freeze the header row
    sheet.views = [{ state: 'frozen', ySplit: 1 }]

    // Auto-filter
    sheet.autoFilter = { from: 'A1', to: `J${lastDataRow}` }

    // Generate and download
    const buffer = await workbook.xlsx.writeBuffer()
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `oppfolgingsoversikt_${selectedClasses.join('-')}_${todayDdMmYyyy()}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
  }

  const generateOppfolgingsark = async (student: StudentAbsenceSummary) => {
    const { jsPDF } = await loadJsPdf()
    const doc = new jsPDF({ unit: 'mm', format: 'a4' })
    const pageW = 210
    const pageH = 297
    const marginX = 14
    const usableW = pageW - marginX * 2
    let y = 16

    const { allSubjectEntries, kontaktlaerer, studentInfo } = getAllSubjectEntries(student)
    const radgiver = ownerForClassByRole(student.className, 'Rådgiver')
    const displayClassName = getDisplayClassName(student.className, studentInfo?.programArea)
    const acroSupported =
      typeof (jsPDF as unknown as { AcroFormTextField?: unknown }).AcroFormTextField === 'function' &&
      typeof (doc as unknown as { addField?: unknown }).addField === 'function'

    const addMultilineField = (fieldName: string, x: number, yPos: number, w: number, h: number) => {
      if (!acroSupported) return
      const JsPDFAny = jsPDF as unknown as {
        AcroFormTextField: new () => {
          fieldName: string
          Rect: number[]
          multiline: boolean
          doNotScroll?: boolean
          value: string
          borderWidth: number
          fontSize: number
        }
      }
      const field = new JsPDFAny.AcroFormTextField()
      field.fieldName = fieldName
      field.Rect = [x, yPos, w, h]
      field.multiline = true
      field.doNotScroll = false
      field.value = ''
      field.borderWidth = 0
      field.fontSize = 10
      ;(doc as unknown as { addField: (f: unknown) => void }).addField(field)
    }

    const ensureSpace = (needed: number) => {
      if (y + needed > pageH - 14) {
        doc.addPage()
        y = 16
      }
    }

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(14)
    doc.text('Oppfølgingsark', marginX, y)
    y += 7

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.text(`Elev: ${student.navn}`, marginX, y)
    y += 6
    doc.text(`Klasse: ${displayClassName}`, marginX, y)
    y += 6
    doc.text(`Kontaktlærer: ${kontaktlaerer}`, marginX, y)
    y += 6
    doc.text(`Rådgiver: ${radgiver}`, marginX, y)
    y += 8

    if (acroSupported) {
      doc.setFontSize(8)
      doc.setTextColor(100, 116, 139)
      doc.text('Felt under hvert fag er utfyllbare. Skriv over flere linjer ved behov.', marginX, y)
      y += 6
      doc.setTextColor(0, 0, 0)
    }

    allSubjectEntries.forEach(subjectEntry => {
      const resolvedTeacherPdf = resolveTeacher(subjectEntry.subject, subjectEntry.teacher)
      const teacherText = resolvedTeacherPdf ? ` (Lærer: ${resolvedTeacherPdf})` : ''
      const headerLines = doc.splitTextToSize(`${subjectWithExemptionTag(subjectEntry.subject, subjectEntry.showKroppsovingExemption)}${teacherText}`, usableW - 6)
      const headerLineCount = Array.isArray(headerLines) ? headerLines.length : 1
      const sidemalText = subjectEntry.showSidemalExemption && isNorskSubject(subjectEntry.subject)
        ? '   |   Fritak sidemål'
        : ''
      const gradeText = `T1: ${subjectEntry.grade ?? '-'}${subjectEntry.gradeT2 ? `   |   T2: ${subjectEntry.gradeT2}` : ''}`
      const infoText = `Fravær: ${subjectEntry.percentageAbsence.toFixed(1)}%   |   Karakter: ${gradeText}   |   Varsler: ${subjectEntry.warningCount}${sidemalText}`
      const warningLines = doc.splitTextToSize(
        `Varselbrev sendt: ${formatWarningSummary(subjectEntry.warnings)}`,
        usableW - 6
      )
      const warningLineCount = Array.isArray(warningLines) ? warningLines.length : 1
      const sectionHeight = Math.max(36, 6 + headerLineCount * 4 + 5 + warningLineCount * 4 + 3 + 18 + 3)

      ensureSpace(sectionHeight + 6)

      doc.setDrawColor(203, 213, 225)
      doc.setLineWidth(0.2)
      doc.rect(marginX, y, usableW, sectionHeight)

      doc.setFont('helvetica', 'bold')
      doc.setFontSize(11)
      doc.text(headerLines, marginX + 3, y + 6)

      const infoY = y + 6 + headerLineCount * 4

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(9)
      doc.text(infoText, marginX + 3, infoY)

      const warningY = infoY + 5
      doc.setFontSize(8.5)
      doc.text(warningLines, marginX + 3, warningY)

      // Stor skriveboks under hvert fag.
      const boxY = warningY + warningLineCount * 4 + 2
      const boxH = y + sectionHeight - boxY - 3
      doc.rect(marginX + 3, boxY, usableW - 6, boxH)
      addMultilineField(
        `oppfolging_${student.className}_${student.navn.replace(/\s+/g, '_')}_${normalizeMatch(subjectEntry.subjectGroup)}`,
        marginX + 3,
        boxY,
        usableW - 6,
        boxH
      )

      y += sectionHeight + 6
    })

    ensureSpace(54)
    doc.setDrawColor(203, 213, 225)
    doc.setLineWidth(0.2)
    doc.rect(marginX, y, usableW, 48)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.text('Andre notater', marginX + 3, y + 6)
    const notesBoxY = y + 9
    const notesBoxH = 48 - 12
    doc.rect(marginX + 3, notesBoxY, usableW - 6, notesBoxH)
    addMultilineField(
      `oppfolging_${sanitizeFilenamePart(student.className)}_andre_notater`,
      marginX + 3,
      notesBoxY,
      usableW - 6,
      notesBoxH
    )

    doc.save(buildSingleStudentExportName(student.className, 'pdf'))
  }

  const getAllSubjectEntries = (student: StudentAbsenceSummary) => {
    const studentRecords = data.absences.filter(
      r => r.class === student.className && normalizeMatch(r.navn) === normalizeMatch(student.navn)
    )
    const matchedStudentInfo = findStudentInfoInLookup(studentInfoLookup, student.navn, student.className)

    const teacherCountsForStudent = new Map<string, number>()
    studentRecords.forEach(r => {
      const teacher = r.teacher?.trim()
      if (!teacher) return
      teacherCountsForStudent.set(teacher, (teacherCountsForStudent.get(teacher) ?? 0) + 1)
    })
    const kontaktlaerer =
      Array.from(teacherCountsForStudent.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Ukjent'

    const subjectTeacherMap = new Map<string, string>()
    data.grades
      .filter(g => normalizeMatch(g.navn) === normalizeMatch(student.navn))
      .forEach(g => {
        const resolvedClass = g.class?.trim() || resolveClassFromSubjectLookup(absenceSubjectClassLookup, g.navn, g.subjectGroup)
        if (resolvedClass !== student.className) return
        const key = normalizeSubjectGroupKey(g.subjectGroup)
        if (g.subjectTeacher && key && !subjectTeacherMap.has(key)) {
          subjectTeacherMap.set(key, g.subjectTeacher)
        }
      })

    const studentWarningMap = new Map<string, Array<{ warningType: string; sentDate: string }>>()
    data.warnings
      .filter(w => normalizeMatch(w.navn) === normalizeMatch(student.navn) && w.class === student.className)
      .forEach(w => {
        const key = normalizeSubjectGroupKey(w.subjectGroup)
        if (!studentWarningMap.has(key)) studentWarningMap.set(key, [])
        studentWarningMap.get(key)!.push({ warningType: w.warningType, sentDate: w.sentDate })
      })

    const studentGradeMap = new Map<string, string>()
    const studentGradeMapT2 = new Map<string, string>()
    data.grades
      .filter(g => normalizeMatch(g.navn) === normalizeMatch(student.navn))
      .forEach(g => {
        const resolvedClass = g.class?.trim() || resolveClassFromSubjectLookup(absenceSubjectClassLookup, g.navn, g.subjectGroup)
        if (resolvedClass !== student.className) return
        const halvar = g.halvår.toString().trim().toLowerCase()
        const isT1 = halvar === '1' || halvar.includes('1')
        const isT2 = !isT1 && (halvar === '2' || halvar.includes('2'))
        const key = normalizeSubjectGroupKey(g.subjectGroup)
        if (isT1 && !studentGradeMap.has(key)) studentGradeMap.set(key, g.grade)
        if (isT2 && !studentGradeMapT2.has(key)) studentGradeMapT2.set(key, g.grade)
      })

    const allSubjectsMap = new Map<string, {
      subject: string
      subjectGroup: string
      teacher: string
      percentageAbsence: number
      grade?: string
      gradeT2?: string
      warningCount: number
      warnings: Array<{ warningType: string; sentDate: string }>
      showSidemalExemption: boolean
      showKroppsovingExemption: boolean
    }>()
    studentRecords.forEach(r => {
      const key = `${normalizeMatch(r.subject)}::${normalizeMatch(r.subjectGroup)}`
      const existing = allSubjectsMap.get(key)
      const warnings = studentWarningMap.get(normalizeSubjectGroupKey(r.subjectGroup)) ?? []
      const warningCount = warnings.length
      const grade = studentGradeMap.get(normalizeSubjectGroupKey(r.subjectGroup))
      const gradeT2 = studentGradeMapT2.get(normalizeSubjectGroupKey(r.subjectGroup))

      const sgKey = normalizeSubjectGroupKey(r.subjectGroup)
      const subjectTeacher = subjectTeacherMap.get(sgKey) ?? r.teacher

      if (!existing || r.percentageAbsence > existing.percentageAbsence) {
        allSubjectsMap.set(key, {
          subject: r.subject,
          subjectGroup: r.subjectGroup,
          teacher: subjectTeacher,
          percentageAbsence: r.percentageAbsence,
          grade,
          gradeT2,
          warningCount,
          warnings,
          showSidemalExemption: matchedStudentInfo?.sidemalExemption ?? false,
          showKroppsovingExemption: matchedStudentInfo?.kroppsovingExemption ?? false,
        })
      }
    })

    return {
      kontaktlaerer,
      studentInfo: matchedStudentInfo,
      allSubjectEntries: Array.from(allSubjectsMap.values()).sort((a, b) =>
        a.subject.localeCompare(b.subject, 'nb-NO')
      ),
    }
  }

  const generateOppfolgingsarkDocx = async (student: StudentAbsenceSummary) => {
    const {
      BorderStyle,
      Document,
      HeadingLevel,
      Packer,
      Paragraph,
      Table,
      TableCell,
      TableRow,
      TextRun,
      WidthType,
    } = await loadDocx()

    const { allSubjectEntries, kontaktlaerer, studentInfo } = getAllSubjectEntries(student)
    const radgiver = ownerForClassByRole(student.className, 'Rådgiver')
    const displayClassName = getDisplayClassName(student.className, studentInfo?.programArea)

    const sections: Array<any> = [
      new Paragraph({ text: 'Oppfølgingsark', heading: HeadingLevel.HEADING_1 }),
      new Paragraph({ children: [new TextRun({ text: `Elev: ${student.navn}` })] }),
      new Paragraph({ children: [new TextRun({ text: `Klasse: ${displayClassName}` })] }),
      new Paragraph({ children: [new TextRun({ text: `Kontaktlærer: ${kontaktlaerer}` })] }),
      new Paragraph({ children: [new TextRun({ text: `Rådgiver: ${radgiver}` })] }),
      new Paragraph({ text: '' }),
    ]

    allSubjectEntries.forEach(subjectEntry => {
      const resolvedTeacherDocx = resolveTeacher(subjectEntry.subject, subjectEntry.teacher)
      const teacherText = resolvedTeacherDocx ? ` (Lærer: ${resolvedTeacherDocx})` : ''
      const sidemalText = subjectEntry.showSidemalExemption && isNorskSubject(subjectEntry.subject)
        ? '   |   Fritak sidemål'
        : ''
      const gradeText = `T1: ${subjectEntry.grade ?? '-'}${subjectEntry.gradeT2 ? `   |   T2: ${subjectEntry.gradeT2}` : ''}`
      const infoText = `Fravær: ${subjectEntry.percentageAbsence.toFixed(1)}%   |   Karakter: ${gradeText}   |   Varsler: ${subjectEntry.warningCount}${sidemalText}`
      const warningText = `Varselbrev sendt: ${formatWarningSummary(subjectEntry.warnings)}`

      sections.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                    bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                    left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                    right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                  },
                  children: [
                    new Paragraph({
                      children: [new TextRun({ text: `${subjectWithExemptionTag(subjectEntry.subject, subjectEntry.showKroppsovingExemption)}${teacherText}`, bold: true })],
                    }),
                    new Paragraph({ text: infoText }),
                    new Paragraph({ text: warningText }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ text: '' }),
                    new Paragraph({ text: '' }),
                  ],
                }),
              ],
            }),
          ],
        })
      )
    })

    sections.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                borders: {
                  top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                  bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                  left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                  right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
                },
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: 'Andre notater', bold: true })],
                  }),
                  new Paragraph({ text: '' }),
                  new Paragraph({ text: '' }),
                  new Paragraph({ text: '' }),
                  new Paragraph({ text: '' }),
                  new Paragraph({ text: '' }),
                  new Paragraph({ text: '' }),
                ],
              }),
            ],
          }),
        ],
      })
    )

    const doc = new Document({
      styles: {
        default: {
          document: {
            run: {
              font: 'Calibri',
            },
          },
        },
      },
      sections: [{ children: sections }],
    })

    const blob = await Packer.toBlob(doc)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = buildSingleStudentExportName(student.className, 'docx')
    a.click()
    URL.revokeObjectURL(url)
  }

  // Placed after the export functions (so the handle can call them) and before the empty-list return (hook order).
  useImperativeHandle(exportRef, () => ({
    exportPdf: layout => {
      if (atRiskStudents.length > 0) void generatePDF(layout)
    },
    openSamletOversikt: () => {
      if (atRiskStudents.length > 0) setShowSamletDialog(true)
    },
    exportExcelliste: () => {
      if (atRiskStudents.length > 0) void generateExcelOversikt()
    },
    exportOppfolgingsark: () => void generateOppfolgingsarkForUtvalg(),
    openOppfolgingsoversikt: () => setShowOversiktModal(true),
    exportMissingWarnings: mode => void generateMissingWarningsDocx(mode),
  }))

  const closeOversiktModal = () => setShowOversiktModal(false)

  // One file per person in the selected Rolle filters, each with the listed students in that person's classes.
  const samletPeople = presets
    .filter(person => activeSamletRoles.includes(person.rolle))
    .map(person => {
      const personClasses = new Set(person.klasser)
      const students = atRiskStudents.filter(student => personClasses.has(student.className))
      const shownClasses = person.klasser
        .filter(className => selectedClassSet.has(className))
        .sort((a, b) => a.localeCompare(b, 'nb-NO', { numeric: true }))
      return {
        key: `${person.rolle}|${person.navn}`,
        person,
        students,
        shownClasses,
        missingClasses: person.klasser.length - shownClasses.length,
      }
    })
    .sort((a, b) => a.person.rolle.localeCompare(b.person.rolle, 'nb-NO') || a.person.navn.localeCompare(b.person.navn, 'nb-NO'))
  const isSamletIncluded = (entry: (typeof samletPeople)[number]) =>
    entry.students.length > 0 && !samletExcluded.includes(entry.key)
  const samletFileCount = samletPeople.filter(isSamletIncluded).length
  const anyMissingClasses = samletPeople.some(entry => entry.missingClasses > 0)
  const toggleSamletPerson = (key: string) => {
    setSamletExcluded(current => current.includes(key) ? current.filter(k => k !== key) : [...current, key])
  }
  const setAllSamletPeople = (include: boolean) => {
    const shownKeys = samletPeople.map(entry => entry.key)
    setSamletExcluded(current => include
      ? current.filter(key => !shownKeys.includes(key))
      : Array.from(new Set([...current, ...shownKeys])))
  }

  const runSamletExport = async () => {
    if (samletMode === 'samlet') {
      setShowSamletDialog(false)
      await generatePDF('combined')
      return
    }
    setIsExportingSamlet(true)
    try {
      const { default: JSZip } = await import('jszip')
      const zip = new JSZip()
      for (const entry of samletPeople) {
        if (!isSamletIncluded(entry)) continue
        const file = await generatePDF('combined', {
          students: entry.students,
          classes: entry.shownClasses,
          title: `${entry.person.navn} (${entry.person.rolle})`,
          fileLabel: `${entry.person.rolle}_${entry.person.navn}`,
          collect: true,
        })
        if (file) zip.file(file.fileName, file.blob)
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' })
      const url = URL.createObjectURL(zipBlob)
      const a = document.createElement('a')
      a.href = url
      a.download = `oppfolging_per_person_${todayDdMmYyyy()}.zip`
      a.click()
      URL.revokeObjectURL(url)
    } finally {
      setIsExportingSamlet(false)
      setShowSamletDialog(false)
    }
  }

  const toggleSamletRole = (role: string) => {
    setSamletRoles(activeSamletRoles.includes(role)
      ? activeSamletRoles.filter(r => r !== role)
      : [...activeSamletRoles, role])
  }

  const samletDialog = showSamletDialog && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => { if (!isExportingSamlet) setShowSamletDialog(false) }}>
      <div className="bg-white rounded-xl shadow-xl p-6 w-[26rem] max-h-[85vh] flex flex-col gap-4" onClick={e => e.stopPropagation()}>
        <h2 className="text-base font-semibold text-slate-900">Samlet oversikt (PDF)</h2>
        <div className="space-y-2">
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="radio" name="samlet-mode" checked={samletMode === 'samlet'} onChange={() => setSamletMode('samlet')} className="mt-0.5" />
            <span>
              <span className="font-medium">Én samlet fil</span>
              <span className="block text-xs text-slate-500">Alle {atRiskStudents.length} elever i listen</span>
            </span>
          </label>
          <label className={`flex items-start gap-2 text-sm ${presets.length > 0 ? 'text-slate-700' : 'text-slate-300'}`}>
            <input
              type="radio"
              name="samlet-mode"
              checked={samletMode === 'per-person'}
              disabled={presets.length === 0}
              onChange={() => setSamletMode('per-person')}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">Én fil per person i Rolle-filteret, samlet i en zip-fil</span>
              <span className="block text-xs text-slate-500">
                {presets.length > 0
                  ? 'Hver fil har elevene i listen fra personens klasser'
                  : 'Krever preset-fil med roller og klasser'}
              </span>
            </span>
          </label>
        </div>

        {samletMode === 'per-person' && presets.length > 0 && (
          <div className="flex flex-col gap-2 min-h-0">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {presetRoles.map(role => (
                <label key={role} className="inline-flex items-center gap-1.5 text-sm text-slate-700">
                  <input type="checkbox" checked={activeSamletRoles.includes(role)} onChange={() => toggleSamletRole(role)} className="rounded border-slate-300" />
                  {role}
                </label>
              ))}
            </div>
            {samletPeople.length > 0 && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span>Personer:</span>
                <button type="button" onClick={() => setAllSamletPeople(true)} className="text-sky-700 hover:underline">Alle</button>
                <span>·</span>
                <button type="button" onClick={() => setAllSamletPeople(false)} className="text-sky-700 hover:underline">Ingen</button>
              </div>
            )}
            <div className="overflow-auto rounded border border-slate-200 text-xs">
              {samletPeople.length === 0 ? (
                <p className="p-2 text-slate-500">Velg minst én rolle.</p>
              ) : samletPeople.map(entry => {
                const hasStudents = entry.students.length > 0
                const included = isSamletIncluded(entry)
                return (
                  <label
                    key={entry.key}
                    className={`flex items-baseline justify-between gap-2 px-2 py-1 odd:bg-slate-50 ${hasStudents ? 'cursor-pointer' : 'cursor-not-allowed'}`}
                  >
                    <span className={`inline-flex items-baseline gap-1.5 ${included ? 'text-slate-700' : 'text-slate-400'}`}>
                      <input
                        type="checkbox"
                        checked={included}
                        disabled={!hasStudents}
                        onChange={() => toggleSamletPerson(entry.key)}
                        className="rounded border-slate-300 self-center"
                      />
                      <span className="font-medium">{entry.person.navn}</span>
                      <span className="text-slate-400"> · {entry.person.rolle}</span>
                    </span>
                    <span className={`whitespace-nowrap ${included ? 'text-slate-600' : 'text-slate-400'}`}>
                      {hasStudents ? `${entry.students.length} elever` : 'ingen elever, hoppes over'}
                      {entry.missingClasses > 0 && (
                        <span className="text-amber-700"> · {entry.missingClasses} {entry.missingClasses === 1 ? 'klasse' : 'klasser'} ikke valgt</span>
                      )}
                    </span>
                  </label>
                )
              })}
            </div>
            {anyMissingClasses && (
              <p className="text-xs text-amber-700">
                Bare valgte klasser tas med. Velg alle klasser for å få med alle elevene til hver person.
              </p>
            )}
          </div>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            disabled={isExportingSamlet || (samletMode === 'per-person' && samletFileCount === 0)}
            onClick={() => void runSamletExport()}
            className="flex-1 px-4 py-2 bg-sky-600 text-white text-sm font-medium rounded-lg hover:bg-sky-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {isExportingSamlet
              ? 'Lager filer…'
              : samletMode === 'per-person' ? `Last ned zip (${samletFileCount} ${samletFileCount === 1 ? 'fil' : 'filer'})` : 'Last ned'}
          </button>
          <button
            type="button"
            disabled={isExportingSamlet}
            onClick={() => setShowSamletDialog(false)}
            className="px-4 py-2 text-sm font-medium text-slate-600 rounded-lg hover:bg-slate-100"
          >
            Avbryt
          </button>
        </div>
      </div>
    </div>
  )
  const oversiktModal = showOversiktModal && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={closeOversiktModal}>
      <div className="bg-white rounded-xl shadow-xl p-6 w-80 flex flex-col gap-4" onClick={e => e.stopPropagation()}>
        <h2 className="text-base font-semibold text-slate-900">Oppfølgingsoversikt</h2>
        <p className="text-sm text-slate-600">Velg om du vil ha en tom mal eller en oversikt fylt med de filtrerte elevene og fagene.</p>
        <button
          className="w-full px-4 py-2 bg-sky-600 text-white text-sm font-medium rounded-lg hover:bg-sky-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          disabled={atRiskStudents.length === 0}
          onClick={() => { closeOversiktModal(); void generateOppfolgingsoversikt('populated') }}
        >
          Fyll med filtrerte elever og fag
        </button>
        <button
          className="w-full px-4 py-2 bg-white text-slate-700 text-sm font-medium rounded-lg border border-slate-300 hover:bg-slate-50 transition-colors"
          onClick={() => { closeOversiktModal(); void generateOppfolgingsoversikt('mal') }}
        >
          Tom mal (300 blanke rader)
        </button>
        <button className="text-xs text-slate-400 hover:text-slate-600 mt-1" onClick={closeOversiktModal}>Avbryt</button>
      </div>
    </div>
  )

  if (atRiskStudents.length === 0) {
    return (
      <>
        {oversiktModal}
        <div className="card p-12 text-center">
          <div className="flex justify-center mb-4">
            <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center">
              <span className="text-2xl">✓</span>
            </div>
          </div>
          <p className="text-slate-600 text-lg font-medium">Gode nyheter!</p>
          <p className="text-slate-500">
            Ingen elever overstiger fraværsgrensen på {threshold.toFixed(1)}%
          </p>
        </div>
      </>
    )
  }

  return (
    <div className="space-y-4">
      {oversiktModal}
      {samletDialog}
      {/* Print header — only visible when printing */}
      <div className="print-header hidden">
        <h1 className="text-lg font-bold text-slate-900">Oppfølging - Elever</h1>
        <p className="text-xs text-slate-600">
          Klasser: {selectedClasses.join(', ')} &nbsp;|&nbsp; Grense: {threshold.toFixed(1)}% &nbsp;|&nbsp; {atRiskStudents.length} elever &nbsp;|&nbsp; {new Date().toLocaleDateString('nb-NO')}
        </p>
      </div>

      <div className="flex items-center justify-between no-print">
        <h2 className="text-xl font-bold text-slate-900">
          Elever ({atRiskStudents.length})
        </h2>
        <span className="text-sm text-slate-600">
          Grense: {threshold.toFixed(1)}%
        </span>
      </div>

      {warningCountFilterEnabled && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 no-print">
          Viser elever med minst {Math.max(0, Math.floor(warningCountThreshold))} varsler sendt.
          {' '}
          Typer:
          {' '}
          {[
            includeFravaerWarnings ? 'Fravær' : null,
            includeGrunnlagWarnings ? 'Grunnlag' : null,
          ].filter(Boolean).join(', ') || 'Ingen valgt'}.
          {sortByWarningCountDesc && ' Sortert med flest varsler først.'}
        </div>
      )}

      <div className="space-y-3">
        {atRiskStudents.map(student => {
          const kontaktlaerer = getKontaktlaererForStudent(student)
          const cardKey = `${student.className}-${student.navn}`
          const isExpanded = expandedKey === cardKey
          const warningBreakdown = student.subjects.reduce(
            (acc, subjectEntry) => {
              subjectEntry.warnings.forEach(warning => {
                const type = warning.warningType.toLowerCase()
                if (type.includes('frav')) {
                  acc.fravaer += 1
                } else if (type.includes('vurdering') || type.includes('grunnlag')) {
                  acc.grunnlag += 1
                } else {
                  acc.other += 1
                }
              })
              return acc
            },
            { fravaer: 0, grunnlag: 0, other: 0 }
          )
          const warningTypesCount =
            warningBreakdown.fravaer + warningBreakdown.grunnlag + warningBreakdown.other

          return (
            <div key={cardKey} className="student-card-wrapper">
              <div
                className={`student-card card p-4 border-l-4 transition-all ${
                  student.avbrudd
                    ? 'student-card-avbrudd opacity-60 border-l-amber-400 bg-amber-50'
                    : 'border-l-red-500'
                }`}
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3
                        className={`font-semibold ${
                          student.avbrudd
                            ? 'text-slate-600'
                            : 'text-slate-900'
                        }`}
                      >
                        {student.navn}
                      </h3>
                      <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded text-xs font-medium">
                        {student.className}
                      </span>
                      {student.hasTalentProgram && (
                        <span className="px-2 py-0.5 bg-sky-100 text-sky-700 rounded text-xs font-bold">
                          T
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-medium ${
                          warningTypesCount > 0
                            ? 'bg-red-100 text-red-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        Varsler funnet: {warningTypesCount}
                        {warningTypesCount > 0 && (
                          <>
                            {' '}
                            ({warningBreakdown.fravaer}+{warningBreakdown.grunnlag}
                            {warningBreakdown.other > 0 ? `+${warningBreakdown.other}` : ''})
                          </>
                        )}
                      </span>
                      {student.isAdult && (
                        <span className="px-2 py-0.5 bg-purple-100 text-purple-700 rounded text-xs font-bold">
                          18+
                        </span>
                      )}
                      {student.avbrudd && (
                        <span className="px-2 py-0.5 bg-amber-200 text-amber-800 rounded text-xs font-medium">
                          Avbrudd
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      Kontaktlærer: {kontaktlaerer}
                    </p>

                    <div className="mt-3">
                      <div className="space-y-2">
                        {student.subjects.map(subjectEntry => (
                          <div
                            key={`${subjectEntry.subjectGroup}-${subjectEntry.subject}`}
                            className="flex flex-col gap-1"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="w-fit px-2 py-0.5 rounded text-sm font-medium bg-slate-100 text-slate-700">
                                {subjectEntry.subject}
                              </span>
                              <span
                                className={`w-fit px-2 py-0.5 rounded text-xs font-medium ${
                                  subjectEntry.percentageAbsence > 10
                                    ? 'bg-red-100 text-red-700'
                                    : subjectEntry.percentageAbsence >= 5
                                    ? 'bg-amber-100 text-amber-700'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                                title={showTotalAbsence && subjectEntry.totalPercentage !== undefined
                                  ? `I parentes: totalfravær (udokumentert + dokumentert (D) + (!)${includeRInTotal ? ' + R' : ''}), i % av årstimer`
                                  : undefined}
                              >
                                {subjectEntry.percentageAbsence.toFixed(1)}%
                                {showTotalAbsence && subjectEntry.totalPercentage !== undefined && (
                                  <span className="ml-1 opacity-75">
                                    ({displayedTotalOf(subjectEntry, includeRInTotal)!.toFixed(1)}%)
                                  </span>
                                )}
                              </span>
                              {subjectEntry.grade && (
                                <span className={`w-fit px-2 py-0.5 rounded text-xs font-bold ${['1', '2', 'iv'].includes(subjectEntry.grade.toLowerCase()) ? 'bg-orange-200 text-orange-900' : 'bg-slate-100 text-slate-600'}`}>
                                  Karakter T1: {subjectEntry.grade}
                                </span>
                              )}
                              {subjectEntry.gradeT2 && (
                                <span className={`w-fit px-2 py-0.5 rounded text-xs font-bold ${['1', '2', 'iv'].includes(subjectEntry.gradeT2.toLowerCase()) ? 'bg-orange-200 text-orange-900' : 'bg-slate-100 text-slate-600'}`}>
                                  Karakter T2: {subjectEntry.gradeT2}
                                </span>
                              )}
                              {student.sidemalExemption && isNorskSubject(subjectEntry.subject) && (
                                <span className="w-fit px-2 py-0.5 rounded text-xs font-bold bg-emerald-100 text-emerald-800">
                                  Fritak sidemål
                                </span>
                              )}
                              {showsKroppsovingExemption(subjectEntry.subject, student.kroppsovingExemption) && (
                                <span
                                  className="w-fit px-2 py-0.5 rounded text-xs font-bold bg-emerald-100 text-emerald-800"
                                  title={KROPPSOVING_EXEMPTION_TITLE}
                                >
                                  {KROPPSOVING_EXEMPTION_TAG}
                                </span>
                              )}
                            </div>
                            {subjectEntry.teacher && (
                              <span className="text-xs text-slate-500 pl-2">
                                Lærer: {resolveTeacher(subjectEntry.subject, subjectEntry.teacher)}
                              </span>
                            )}
                            {subjectEntry.warnings.length > 0 && (
                              <div className="text-xs text-slate-600 pl-2 space-y-0.5">
                                {groupWarnings(subjectEntry.warnings).map(
                                  ([label, entries]) => {
                                    const fromDate = vurderingFromDate ? parseFlexibleDate(vurderingFromDate) : null
                                    return (
                                    <div key={label}>
                                      <span className="font-semibold">
                                        {label}:
                                      </span>{' '}
                                      {entries.map((e, i) => {
                                        const isoDate = parseFlexibleDate(e.iso)
                                        const highlight = fromDate && isoDate && isoDate >= fromDate
                                        return (
                                          <span key={i} className={`${dateColor(e.display)}${highlight ? ' underline font-semibold' : ''}`}>{e.display}{i < entries.length - 1 ? ', ' : ''}</span>
                                        )
                                      })}
                                    </div>
                                    )
                                  }
                                )}
                              </div>
                            )}
                            {subjectEntry.warnings.length === 0 && subjectEntry.percentageAbsence >= 5 && (
                              <div className="text-xs text-slate-400 pl-2">
                                Ingen varsel funnet for dette faget
                              </div>
                            )}

                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="no-print ml-4 flex flex-col gap-2 shrink-0">
                    <button
                      onClick={() => void generateOppfolgingsark(student)}
                      className="px-3 py-2 bg-emerald-100 text-emerald-800 rounded hover:bg-emerald-200 transition-colors flex items-center space-x-1"
                    >
                      <FileText className="w-4 h-4" />
                      <span className="text-sm font-medium">Oppfølgingsark PDF</span>
                    </button>
                    <button
                      onClick={() => void generateOppfolgingsarkDocx(student)}
                      className="px-3 py-2 bg-indigo-100 text-indigo-800 rounded hover:bg-indigo-200 transition-colors flex items-center space-x-1"
                    >
                      <FileText className="w-4 h-4" />
                      <span className="text-sm font-medium">Oppfølgingsark DOCX</span>
                    </button>
                    <button
                      onClick={() =>
                        setExpandedKey(isExpanded ? null : cardKey)
                      }
                      className="px-3 py-2 bg-sky-100 text-sky-700 rounded hover:bg-sky-200 transition-colors flex items-center space-x-1"
                    >
                      {isExpanded ? (
                        <X className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                      <span className="text-sm font-medium">
                        {isExpanded ? 'Lukk' : 'Detaljer'}
                      </span>
                    </button>
                    {(() => {
                      const intake = formatIntakePoints(student.intakePoints)
                      const toneClasses = intake.empty
                        ? 'bg-green-600 border-green-600 text-transparent'
                        : intake.tone === 'green'
                        ? 'bg-green-100 border-green-200 text-green-800'
                        : 'bg-slate-100 border-slate-200 text-slate-700'

                      return (
                        <div className={`w-full min-h-10 rounded border flex items-center justify-center text-sm font-semibold ${toneClasses}`}>
                          {intake.label || '•'}
                        </div>
                      )
                    })()}
                  </div>
                </div>
              </div>
              {isExpanded && (
                <div className="no-print border border-t-0 border-slate-200 rounded-b-lg overflow-hidden">
                  <StudentDetail
                    data={data}
                    selectedClass={student.className}
                    selectedStudent={student.navn}
                    threshold={threshold}
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
