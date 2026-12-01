import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, X } from 'lucide-react'
import {
  buildMissingWarningMessage,
  formatMissingWarningPercent,
  subjectLabel,
} from '../missingWarningsUtils'
import type { TeacherMissingWarnings } from '../missingWarningsUtils'

interface MissingWarningsMessagesProps {
  groups: TeacherMissingWarnings[]
  threshold: number
  copiedTeachers: ReadonlySet<string>
  onCopied: (teacher: string) => void
  onClose: () => void
}

// Writes both HTML (bold subjects in Outlook/Teams) and plain text. The copy-event route stores the HTML
// as-is; the async Clipboard API is the fallback when execCommand is unavailable.
const copyRichText = async (html: string, text: string): Promise<boolean> => {
  let written = false
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return
    event.clipboardData.setData('text/html', html)
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
    written = true
  }
  document.addEventListener('copy', onCopy)
  try {
    document.execCommand('copy')
  } catch {
    written = false
  } finally {
    document.removeEventListener('copy', onCopy)
  }
  if (written) return true

  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ])
      return true
    }
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export default function MissingWarningsMessages({
  groups,
  threshold,
  copiedTeachers,
  onCopied,
  onClose,
}: MissingWarningsMessagesProps) {
  const cards = useMemo(
    () => groups.map(group => ({ group, message: buildMissingWarningMessage(group) })),
    [groups]
  )
  const copiedCount = groups.filter(group => copiedTeachers.has(group.teacher)).length
  const [expandedTeachers, setExpandedTeachers] = useState<ReadonlySet<string>>(() => new Set())
  const toggleExpanded = (teacher: string) => {
    setExpandedTeachers(current => {
      const next = new Set(current)
      if (next.has(teacher)) next.delete(teacher)
      else next.add(teacher)
      return next
    })
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const copyMessage = async (teacher: string, html: string, text: string) => {
    if (await copyRichText(html, text)) onCopied(teacher)
    else window.alert('Kunne ikke kopiere meldingen til utklippstavlen.')
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="missing-warnings-messages-title"
        className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 p-5 border-b border-slate-200">
          <div>
            <h2 id="missing-warnings-messages-title" className="text-base font-semibold text-slate-900">
              Manglende varsler – meldinger til faglærere
            </h2>
            <p className="text-xs text-slate-500">
              Fravær over {threshold.toFixed(1).replace('.', ',')}% uten fraværsvarsel · {groups.length} lærere · {copiedCount} kopiert
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Lukk"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-5">
          {cards.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-8">Ingen manglende varsler i valgte klasser.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {cards.map(({ group, message }) => {
                const copied = copiedTeachers.has(group.teacher)
                const expanded = expandedTeachers.has(group.teacher)
                const listId = `missing-warnings-list-${group.teacher.replace(/\W+/g, '-')}`
                return (
                  <div
                    key={group.teacher}
                    className={`rounded-lg border p-4 flex flex-col gap-3 transition-colors ${
                      copied ? 'bg-green-50 border-green-300' : 'bg-white border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{group.teacher}</h3>
                        <button
                          type="button"
                          onClick={() => toggleExpanded(group.teacher)}
                          aria-expanded={expanded}
                          aria-controls={listId}
                          className="mt-0.5 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
                        >
                          {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          {group.studentCount} {group.studentCount === 1 ? 'elev' : 'elever'} i {group.subjects.length} fag
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyMessage(group.teacher, message.html, message.text)}
                        title="Kopier meldingen til utklippstavlen"
                        className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                          copied
                            ? 'bg-green-100 text-green-800 border-green-300 hover:bg-green-200'
                            : 'bg-sky-600 text-white border-sky-600 hover:bg-sky-700'
                        }`}
                      >
                        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copied ? 'Kopiert' : 'Melding'}
                      </button>
                    </div>

                    {expanded && (
                      <div id={listId} className="space-y-2">
                        {group.subjects.map(subject => (
                          <div key={`${subject.subject}::${subject.subjectGroup}`}>
                            <p className="text-xs font-semibold text-slate-700">{subjectLabel(subject)}</p>
                            <ul className="mt-0.5 space-y-0.5">
                              {subject.entries.map(entry => (
                                <li
                                  key={`${entry.studentName}::${entry.className}`}
                                  className="flex justify-between gap-3 text-sm text-slate-700"
                                >
                                  <span>{entry.studentName}</span>
                                  <span className="tabular-nums font-medium text-amber-700">
                                    {formatMissingWarningPercent(entry.percentageAbsence)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className={`border-t pt-2 text-xs leading-relaxed text-slate-600 ${copied ? 'border-green-300' : 'border-slate-300'}`}>
                      {message.segments.map((segment, index) =>
                        segment.bold
                          ? <strong key={index} className="font-semibold text-slate-800">{segment.text}</strong>
                          : <span key={index}>{segment.text}</span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
