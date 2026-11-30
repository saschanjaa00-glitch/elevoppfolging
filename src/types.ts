export type PresetRole = 'Avdelingsleder' | 'Rådgiver' | string;

export interface PresetRecord {
  navn: string;
  rolle: PresetRole;
  klasser: string[];
}
export interface AbsenceRecord {
  navn: string
  class: string
  subject: string
  subjectGroup: string
  percentageAbsence: number
  hoursAbsence: number
  // Optional columns from the full fravær report (hours, H1+H2); absent in older/simpler files
  annualHours?: number
  documentedHours?: number
  rHours?: number
  exclamationHours?: number
  teacher: string
  kontaktlaerer?: string
  avbrudd: boolean
}

export interface WarningRecord {
  navn: string
  class: string
  subjectGroup: string
  warningType: string
  sentDate: string
  isAdult: boolean
}

export type StudentGender = 'girl' | 'boy'

export interface StudentInfoRecord {
  navn: string
  fornavn: string
  etternavn: string
  class?: string
  isAdult: boolean
  gender: StudentGender | null
  programArea: string
  sidemalExemption: boolean
  // Content in the Elevfil column "Fritak i kroppsøving"
  kroppsovingExemption: boolean
  intakePoints: number | null
  phone?: string
}

export interface StudentAbsenceSummary {
  navn: string
  className: string
  maxPercentage: number
  totalHours: number
  subjects: Array<{
    subject: string
    subjectGroup: string
    teacher?: string
    percentageAbsence: number
    // Udok. + D + (!) as % of årstimer; only set when the fravær file has the hour columns
    totalPercentage?: number
    rPercentage?: number
    warnings: Array<{ warningType: string; sentDate: string }>
    grade?: string
    gradeT2?: string
    inheritsFromSubject?: string
  }>
  avbrudd: boolean
  hasWarnings: boolean
  isAdult: boolean
  programArea?: string
  sidemalExemption: boolean
  kroppsovingExemption: boolean
  intakePoints: number | null
  hasTalentProgram: boolean
}

export interface GradeRecord {
  navn: string
  class?: string
  subjectGroup: string
  fagkode: string
  grade: string
  subjectTeacher?: string
  halvår: string
  skoleår?: string
  assessmentType?: string
}

export interface DataStore {
  absences: AbsenceRecord[]
  warnings: WarningRecord[]
  grades: GradeRecord[]
  studentInfo: StudentInfoRecord[]
  warningFileCreatedDate?: string
  skoleår?: string
}
