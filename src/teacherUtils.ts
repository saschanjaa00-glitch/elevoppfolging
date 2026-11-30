// Toppidrett 1–3 (IDR3001–3003 / IDR3013–3015) and Toppidrett og prestasjonsutvikling 2–3 (IDRPF08/09):
// the teacher depends on the pupil's sport, so the timetable teacher is not meaningful.
const TOPPIDRETT_SUBJECT_RE = /^toppidrett( og prestasjonsutvikling)? [1-3]$/

export const isToppidrettSubject = (subjectName: string): boolean =>
  TOPPIDRETT_SUBJECT_RE.test(subjectName.toLowerCase().trim().replace(/\s+/g, ' '))

export function resolveTeacher(subjectName: string, teacher: string): string {
  return isToppidrettSubject(subjectName) ? 'Avhenger av idrett' : teacher
}
