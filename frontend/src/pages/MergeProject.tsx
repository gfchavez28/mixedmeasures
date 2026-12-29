import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useParams, useNavigate, Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LoadState } from '@/components/LoadStatus'
import UploadLimitNote from '@/components/UploadLimitNote'
import ImportStepRail from '@/components/ImportStepRail'
import { useListLoad } from '@/hooks/useListLoad'
import {
  Bot, GitMerge, Check, Users, TriangleAlert, Sparkles, Info,
  CircleAlert, LoaderCircle, ArrowLeft, FileInput, Link2, ArrowRight,
} from 'lucide-react'
import { toast } from 'sonner'
import { projectPortabilityApi, codesApi, codeAnalysisApi, ApiError, serverDetailMessage } from '@/lib/api'
import { forgetCachedProjectPages } from '@/lib/project-cache'
import { mergeFailure } from '@/lib/project-lifecycle-copy'
import type {
  ImportValidationResult, MergeCoderPreview, MergeCodePreview, MergeReport,
  MergeDivergenceDetail, MergeDivergenceKind, CoderMappingDecision, CodeMappingDecision, Code,
} from '@/lib/api'
import { useProjectLayout } from '@/layouts/ProjectLayout'
import { resetCoderRoster } from '@/hooks/useCoders'
import { isMachineCoder } from '@/lib/coding-layers'
import { describeProvenance } from '@/lib/machine-coder'
import { coderColor, coderInitials } from '@/lib/coder-color'
import { getContrastColor, cn } from '@/lib/utils'
import { consumePendingMerge } from '@/lib/pending-merge'
import { MMPROJECT_ACCEPT, MMPROJECT_FORMAT_LABEL, isSupportedProjectFile } from '@/lib/mm-formats'
import { MAX_PROJECT_FILE_BYTES, checkImportFiles } from '@/lib/upload-limits'
import { useStepFocus } from '@/hooks/useStepFocus'
import { useElapsedSeconds } from '@/hooks/useElapsedSeconds'
import {
  ANNOUNCE_EVERY_SECONDS, elapsedNote, fillFraction, isOverEstimate, stillWorkingMessage,
} from '@/lib/elapsed-progress'
import { estimatedMergeSeconds } from '@/lib/merge-estimate'
import { describeScaleCrossing, scaleRange } from '@/lib/magnitude'
import {
  defaultDecisions, decisionToValue, parseDecisionValue, buildCoderMapping,
  newCoderCounts, nameInUseNote, confirmBlocker, matchNote, agreementNote, fileCoderWork,
} from '@/lib/merge-coder-mapping'
import {
  defaultCodeDecisions, applyBulkCode, buildCodeMapping, codeDecisionSummary,
  bestCandidate, combinedLabel, buildMergePlan, MERGE_LINK_BAR, MERGE_COLLAPSE_BAR,
  bulkCodeTargets, nameMatchKind, namePercent, BULK_CODE_BLOCKED,
  type BulkCodeAction, type LocalCodeLite, type MergeReviewRow,
} from '@/lib/merge-code-mapping'
import { modeDisabledProps, MODE_DISABLED_CLASS } from '@/lib/mode-disabled'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Card, CardContent } from '@/components/ui/card'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { SAFETY_COPIES_QUERY_KEY } from '@/lib/safety-copies'
import { mergeReportRows, mergeReportNotes } from '@/lib/merge-report-rows'
import { mergeAdditionsLines, MERGE_ADDS_NOTHING } from '@/lib/merge-additions'
import type { MergeAdditions } from '@/lib/api/project-portability'
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel,
  SelectTrigger, SelectValue,
} from '@/components/ui/select'

type Step = 'loading' | 'upload' | 'confirm' | 'reconcile' | 'review' | 'merging' | 'report' | 'diverged' | 'unknown'

/** Steps that are a spinner rather than a place to be: moving focus onto one
 *  only to move it again a moment later announces nothing (#935). */
const TRANSIENT_STEPS: Step[] = ['loading', 'merging']

const codings = (n: number) => `${n.toLocaleString()} coding${n === 1 ? '' : 's'}`

// A dual-encoded coder chip (color + initials), mirroring CoderFilterPopover.
function CoderChip({ name, colorSeed }: { name: string; colorSeed: number }) {
  const bg = coderColor({ id: colorSeed, display_color: null })
  return (
    <span
      className="inline-flex items-center justify-center rounded-full font-semibold leading-none px-1 text-[8px] flex-shrink-0"
      style={{ backgroundColor: bg, color: getContrastColor(bg), minWidth: '16px', height: '16px' }}
      aria-hidden="true"
    >
      {coderInitials(name)}
    </span>
  )
}

// A small code-color dot. `ring` cuts it out from a tinted background (the result column).
function Dot({ color, ring }: { color: string | null; ring?: boolean }) {
  return (
    <span
      className={cn('inline-block w-2.5 h-2.5 rounded-full flex-none', ring && 'ring-2 ring-white dark:ring-mm-surface')}
      style={{ backgroundColor: color ?? '#9ca3af' }}
      aria-hidden="true"
    />
  )
}

/**
 * #1015 — the wait while the merge runs. It was a spinner and "Merging…" for as
 * long as it took (49 s on a 40,000-row dataset when filed), with nothing a
 * screen reader could hear. Now: what is happening, a fill paced by a size-based
 * estimate that never claims to finish, the elapsed time beside that estimate,
 * and a status line spoken once at the start and every 30 s after
 * (`lib/elapsed-progress.ts`, shared with the dataset import).
 */
export function MergingStep({ fileSizeBytes }: { fileSizeBytes: number }) {
  const estimate = estimatedMergeSeconds(fileSizeBytes)
  const elapsed = useElapsedSeconds(true)
  const over = isOverEstimate(elapsed, estimate)
  const bucket = Math.floor(elapsed / ANNOUNCE_EVERY_SECONDS)
  // The spoken line changes only when a 30-second bucket is crossed, so the live
  // region fires on those moments and not on every tick.
  const spoken = bucket === 0
    ? `Merging. This usually takes about ${estimate} seconds for a file this size.`
    : stillWorkingMessage(bucket * ANNOUNCE_EVERY_SECONDS, over)
  return (
    <div className="py-12 max-w-md mx-auto space-y-3 text-center">
      <p className="flex items-center justify-center gap-2 text-sm font-medium text-mm-text">
        <LoaderCircle className="w-4 h-4 animate-spin" aria-hidden="true" /> Merging…
      </p>
      <p className="text-sm text-mm-text-muted">
        A safety copy of your project is saved first, then the file's codings are added.
      </p>
      <div aria-hidden="true" className="h-2 w-full overflow-hidden rounded-full bg-primary/20">
        <div
          className="h-full bg-primary transition-[width] duration-500 ease-out motion-reduce:transition-none"
          style={{ width: `${(fillFraction(elapsed, estimate) * 100).toFixed(1)}%` }}
        />
      </div>
      <p className="text-xs text-mm-text-muted" aria-hidden="true">
        {elapsedNote(elapsed, estimate, over)}
      </p>
      <p role="status" className="sr-only">{spoken}</p>
    </div>
  )
}

export default function MergeProject() {
  const { projectId } = useParams<{ projectId: string }>()
  const targetId = parseInt(projectId || '0')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { project } = useProjectLayout()

  const [step, setStep] = useState<Step>('loading')
  const [file, setFile] = useState<File | null>(null)
  const [mergeCoders, setMergeCoders] = useState<MergeCoderPreview[]>([])
  const [decisions, setDecisions] = useState<Record<number, CoderMappingDecision>>({})
  const [renames, setRenames] = useState<Record<number, string>>({})
  const [codesPreview, setCodesPreview] = useState<MergeCodePreview[]>([])
  const [codeDecisions, setCodeDecisions] = useState<Record<string, CodeMappingDecision>>({})
  // #1190 (D15) — what the merge would also add, from validate; shown on Review.
  const [additions, setAdditions] = useState<MergeAdditions | null>(null)
  const [report, setReport] = useState<MergeReport | null>(null)
  // The recovery snapshot's filename, so the sentence promising one can NAME it.
  const [safetyBackup, setSafetyBackup] = useState<string | null>(null)
  const [divergence, setDivergence] = useState<MergeDivergenceDetail | null>(null)
  // #1470 — a refusal the PREVIEW predicted stops the flow before Confirm coders, so the
  // rail must not mark that step completed (as it does for a refusal from the merge).
  const [refusedBeforeConfirm, setRefusedBeforeConfirm] = useState(false)
  // #1232 — the sentence for a merge the client stopped waiting for (`unknown`).
  const [unknownOutcome, setUnknownOutcome] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const resolvedRef = useRef(false)

  // The local codebook (active, non-universal) — drives the reconcile target picker + the
  // review provenance matrix. Same query key the rest of the app uses.
  const codesQuery = useQuery({
    queryKey: ['codes', targetId],
    queryFn: () => codesApi.list(targetId),
    enabled: !!targetId,
  })
  const codesData = codesQuery.data
  /**
   * #963 Tier 3 — the LOCAL codebook, and the highest-consequence row of this
   * tier.
   *
   * Both steps below were gated on `!codesLoading`, and `isLoading` is
   * `isPending && isFetching` — false the moment a failure settles. So a failed
   * request left `localCodes` as `[]`, and then:
   *   · the reconcile step offered no local code to collapse or link ONTO, so
   *     every divergent code's only remaining action is "create new";
   *   · the review step drew its provenance matrix over an empty codebook and
   *     said how many codes change — over nothing;
   *   · the server does NOT catch it. `_assert_merge_compatible` refuses only
   *     UNDECIDED divergent codes, and "create new" for all of them is a
   *     perfectly decided mapping.
   * The merge would then duplicate the colleague's whole codebook into the
   * target, and the way back is the pre-merge safety copy.
   *
   * 🔴 **So this one BLOCKS, and that is the opposite of the decision Tier 1
   * took for the import wizards — deliberately.** There the failed list was an
   * auxiliary duplicate-NAME check: blocking would have lost an import the
   * researcher could not finish, while proceeding costs a rename. Here the
   * failed list IS the substance of the step, and proceeding corrupts the
   * target. The rule underneath both is the same — compare what is lost by
   * waiting against what is lost by proceeding — and it points the other way.
   */
  const codesLoad = useListLoad(codesQuery)
  const localCodes: LocalCodeLite[] = useMemo(
    () => (codesData?.codes ?? [])
      .filter((c: Code) => !c.is_universal && c.is_active)
      .map((c: Code) => ({ id: c.id, name: c.name, color: c.color, magnitude_scale: c.magnitude_scale ?? null })),
    [codesData],
  )

  const hasCodesToReconcile = codesPreview.length > 0

  // Seed both coder + code decisions from a freshly-arrived preview (smart defaults).
  const seedFromValidation = useCallback((v: ImportValidationResult, f: File) => {
    const cs = v.merge_coders ?? []
    const codes = v.merge_codes_preview ?? []
    setFile(f)
    setMergeCoders(cs)
    setDecisions(defaultDecisions(cs))
    setCodesPreview(codes)
    setCodeDecisions(defaultCodeDecisions(codes))
    setAdditions(v.merge_additions ?? null)
    // #1470 (D70) — the preview says the merge WILL be refused: the copy withdrew someone
    // this project still holds. Say so now, before any coder or code decision is asked
    // for, with the same screen the merge's own 409 opens.
    const held = v.merge_additions?.withdrawn_here ?? []
    if (held.length > 0) {
      setDivergence({ error: 'merge_divergence', kind: 'withdrawal', withdrawn_here: held })
      setRefusedBeforeConfirm(true)
      setStep('diverged')
      return
    }
    setStep('confirm')
  }, [])

  // Consume the Dashboard handoff once and seed the flow from it. The run-once ref guard is
  // load-bearing: StrictMode double-invokes this effect, and the FIRST run already consumed
  // the one-shot handoff — without the guard the second run sees null and the `else` would
  // clobber a freshly-seeded 'confirm' back to 'upload'.
  useEffect(() => {
    if (resolvedRef.current) return
    resolvedRef.current = true
    const pending = consumePendingMerge(targetId)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot handoff seed
    if (pending) seedFromValidation(pending.validation, pending.file)
    else setStep('upload')
  }, [targetId, seedFromValidation])

  // Upload fallback: validate a freshly-dropped file and require it to match THIS project.
  const handleUpload = useCallback(async (f: File) => {
    setUploadError(null)
    // #1012: refuse a wrong-type or over-limit file here, by name. A wrong file
    // used to be uploaded whole and reported as "could not be read", and one over
    // the 500 MB limit got the same sentence for a different reason.
    const { accepted, message } = checkImportFiles([f], {
      isSupported: isSupportedProjectFile, formatLabel: MMPROJECT_FORMAT_LABEL,
      noun: 'project', maxBytes: MAX_PROJECT_FILE_BYTES,
    })
    if (accepted.length === 0) {
      setUploadError(message)
      return
    }
    try {
      const v = await projectPortabilityApi.validateImport(f)
      if (v.existing_project?.id !== targetId) {
        setUploadError(
          v.existing_project
            ? `This file matches "${v.existing_project.name}", not this project. Open that project to merge.`
            // #1321 — the likeliest cause is a colleague's copy that was given a NEW identity
            // when it was imported (as an independent project, or by any version before
            // 1.5.8, which offered only that). No way back exists in this version (D15 plans
            // one for 1.5.9; not yet filed), so the remedy is a fresh copy, said as such.
            : 'This file does not share this project’s identity, so it cannot be merged here. A copy '
              + 'imported as an independent project, or by a version of Mixed Measures before 1.5.8, was '
              + 'given a new identity and cannot be merged back. To collect new coding, export this '
              + 'project again and have it imported with Import, which keeps the identity.',
        )
        return
      }
      seedFromValidation(v, f)
    } catch (err) {
      // #1203: the server's sentence first — a file from a newer version WAS read,
      // and "could not be read" sent the researcher looking for a damaged file
      // instead of an update.
      setUploadError(serverDetailMessage(err) ?? 'That file could not be read as an .mmproject.')
    }
  }, [targetId, seedFromValidation])

  const setDecision = useCallback((originalId: number, value: string) => {
    setDecisions(prev => ({ ...prev, [originalId]: parseDecisionValue(value) }))
  }, [])
  const setCodeDecision = useCallback((uuid: string, d: CodeMappingDecision) => {
    setCodeDecisions(prev => ({ ...prev, [uuid]: d }))
  }, [])
  const localNameById = useMemo(
    () => Object.fromEntries(localCodes.map(c => [c.id, c.name])),
    [localCodes],
  )
  const onBulkCode = useCallback((action: 'new' | 'collapse' | 'link') => {
    setCodeDecisions(prev => applyBulkCode(action, codesPreview, prev, localNameById))
  }, [codesPreview, localNameById])

  // #1034 — split by kind: a new PERSON turns on consensus and agreement, a new
  // MODEL turns on neither, and one number for both said it did.
  const newCoders = useMemo(() => newCoderCounts(mergeCoders, decisions), [mergeCoders, decisions])
  // #1273 — "enables agreement" is decided against the people ALREADY coding this project
  // (its coder coverage: non-archived people — an archived coder does not vote). The key
  // is `useProjectCoderKinds`', so the two share one request.
  const coverageQuery = useQuery({
    queryKey: ['coder-coverage', targetId, null, null, null, ''],
    queryFn: () => codeAnalysisApi.coderCoverage(targetId),
    enabled: !!targetId,
    staleTime: 60_000,
  })
  const peopleHereIds = useMemo(
    () => coverageQuery.data?.coders.filter(c => !isMachineCoder(c) && !c.archived).map(c => c.user_id),
    [coverageQuery.data],
  )
  const agreement = useMemo(
    () => agreementNote(mergeCoders, decisions, peopleHereIds),
    [mergeCoders, decisions, peopleHereIds],
  )
  // #1352 — a coder who only shares a name is unanswered until the researcher answers.
  const blocker = useMemo(() => confirmBlocker(mergeCoders, decisions), [mergeCoders, decisions])

  // Confirm coders → reconcile codes (if any are divergent) → review.
  const afterConfirm = useCallback(() => setStep(hasCodesToReconcile ? 'reconcile' : 'review'), [hasCodesToReconcile])

  const runMerge = useCallback(async () => {
    if (!file) return
    // 🔴 #1352 — the payload is built BEFORE the step leaves Review. `buildCoderMapping`
    // throws on a coder with no decision; thrown inside the request's `try` below, it read
    // as a request that got no answer ("whether the merge finished is not known") when
    // nothing had been sent. Back to the confirm step instead, whose blocker names the coder.
    let coderMapping: ReturnType<typeof buildCoderMapping>
    try {
      coderMapping = buildCoderMapping(mergeCoders, decisions, renames)
    } catch {
      setStep('confirm')
      return
    }
    setStep('merging')
    try {
      const result = await projectPortabilityApi.importProject(file, {
        mode: 'merge',
        targetProjectId: targetId,
        coderMapping,
        codeMapping: buildCodeMapping(codesPreview, codeDecisions),
      })
      // The merge changed codings, the roster, the codebook, and every analysis surface
      // for this project. #1206: every page not on screen is FORGOTTEN and this one
      // refetches — the `includes(targetId)` predicate this replaces missed the
      // entity-first keys (`['segments', cid]` carries no project id) and only
      // invalidated, so a page opened next still painted the pre-merge copy first.
      forgetCachedProjectPages(queryClient, { refreshActive: true })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      // #964: RESET, not invalidate — an invalidated roster keeps serving the
      // pre-merge coders as an answer until the refetch lands.
      void resetCoderRoster(queryClient)
      // #919: the merge wrote a safety copy, and Settings lists them.
      queryClient.invalidateQueries({ queryKey: SAFETY_COPIES_QUERY_KEY })
      setReport(result.merge_report)
      setSafetyBackup(result.safety_backup_filename)
      setStep('report')
      toast.success(`Merge complete — ${codings(result.merge_report?.applications_added ?? 0)} added.`)
    } catch (err) {
      const detail = err instanceof ApiError && err.status === 409
        ? (err.response.data as { detail?: MergeDivergenceDetail })?.detail
        : null
      if (detail) {
        // Segmentation divergence is only knowable at merge time → terminal refusal.
        setDivergence(detail)
        setStep('diverged')
      } else {
        // #1232 — the server's sentence (#977's merge refusals reached no screen),
        // else what is known. The Dashboard's import catch is the model: a request
        // the client gave up on may have finished, so the pages are forgotten and
        // the one on screen refetches (#1206) — on every failure, as there.
        const failure = mergeFailure(err)
        forgetCachedProjectPages(queryClient, { refreshActive: true })
        queryClient.invalidateQueries({ queryKey: ['projects'] })
        // A merge that got past its refusals wrote its safety copy first (#919),
        // whether or not it then finished; Settings lists them.
        queryClient.invalidateQueries({ queryKey: SAFETY_COPIES_QUERY_KEY })
        if (failure.unknown) {
          // #964: a merge that finished created the file's coders.
          void resetCoderRoster(queryClient)
          // Never back to Review: its Merge button would send the same decisions
          // again, and a finished merge repeated adds every new coder twice (#1246).
          setUnknownOutcome(failure.sentence)
          setStep('unknown')
        } else {
          toast.error(failure.sentence, { duration: 10_000 })
          setStep('review')
        }
      }
    }
  }, [file, targetId, mergeCoders, decisions, renames, codesPreview, codeDecisions, queryClient])

  const title = project?.name ?? 'this project'
  const incomingLabel = mergeCoders.length === 1 ? mergeCoders[0].username : 'Incoming file'

  // Dynamic stepper: drop "Reconcile codes" when the codebook is shared-frozen.
  // #1184: the shared rail takes `{ key, label }`; here the label IS the key, and
  // `labelForStep` is the total mapping every wizard now writes (this one was the
  // model).
  const showChoose = step === 'upload' || step === 'loading'
  const steps = [
    ...(showChoose ? ['Choose file'] : []),
    'Confirm coders',
    ...(hasCodesToReconcile ? ['Reconcile codes'] : []),
    'Review', 'Done',
  ].map(label => ({ key: label, label }))
  // #1232: `unknown` stays on Review — "Done" would say the merge finished.
  const labelForStep: Record<Step, string> = {
    loading: 'Choose file', upload: 'Choose file', confirm: 'Confirm coders',
    reconcile: 'Reconcile codes', review: 'Review', merging: 'Review',
    report: 'Done', diverged: refusedBeforeConfirm ? 'Confirm coders' : 'Review', unknown: 'Review',
  }

  /**
   * #935 — where focus goes when the step changes.
   *
   * Measured: clicking *Continue to review* kept the scroll offset of a step
   * taller than the viewport, so the Review step opened with its heading behind
   * the rail, and `Tab` landed on *Skip to main content* — focus had been on a
   * button that unmounted, so it fell to `<body>`. A stepper that moves the
   * researcher without telling them where they are is the same defect twice.
   *
   * ⚠️ Transient steps are deliberately excluded: `loading` and `merging` are
   * spinners, and moving focus onto one only to move it again a second later
   * announces nothing useful. The step AFTER them moves it.
   *
   * #1011: now the shared `useStepFocus`, which also stops this taking focus on
   * ARRIVAL — the page opens on `loading`, and the step it settles on first (the
   * upload fallback, or the handed-off confirm step) is arrival, not a change.
   */
  const headingRef = useStepFocus(step, TRANSIENT_STEPS)

  const reviewPlan = useMemo(
    () => buildMergePlan(localCodes, codesPreview, codeDecisions),
    [localCodes, codesPreview, codeDecisions],
  )

  return (
    <div className="h-full overflow-auto">
      <div className="max-w-4xl mx-auto px-4 py-6">
        <div className="flex items-center gap-2 mb-1 text-mm-text">
          <GitMerge className="w-5 h-5 text-primary" />
          <h1 className="text-xl font-semibold">Merge coding into {title}</h1>
        </div>
        <p className="text-sm text-mm-text-muted mb-6">
          Add a colleague's codings to your copy of this project. Shared sources are matched
          by identity; only their codings and annotations are brought in.
        </p>

        {/* Progress steps */}
        <ImportStepRail
          label="Merge progress"
          steps={steps}
          current={labelForStep[step]}
          accent="primary"
          className="mb-8"
        />

        {step === 'loading' && (
          <div className="flex items-center justify-center py-16 text-mm-text-muted">
            <LoaderCircle className="w-5 h-5 animate-spin" />
          </div>
        )}

        {/* #963 Tier 3 — the two steps that read the local codebook wait for it,
            and say which of the two non-ready states they are in. Retry rather
            than a dead end: the file is already staged in this page's state, so
            a second attempt costs nothing and losing it would mean starting the
            whole import again. */}
        {(step === 'reconcile' || step === 'review') && codesLoad.status !== 'ready' && (
          <LoadState
            load={codesLoad}
            loadingLabel="Loading your codebook…"
            failedTitle="Your codebook could not be loaded, so this merge cannot be set up."
          />
        )}

        {/* #935 — the step's own heading, and the element focus lands on when the
            step changes. Visually hidden because the progress nav above already
            shows the step name on screen; what was missing was a HEADING to move
            to, not a second copy of the label. `report`, `diverged` and
            `unknown` render their own visible <h2> and take the same ref. */}
        {!['loading', 'merging', 'report', 'diverged', 'unknown'].includes(step) && (
          <h2 ref={headingRef} tabIndex={-1} className="sr-only scroll-mt-24">
            {labelForStep[step]}
          </h2>
        )}

        {step === 'upload' && (
          <Card>
            <CardContent className="py-8 text-center space-y-4">
              <FileInput className="w-10 h-10 mx-auto text-mm-text-faint" />
              <p className="text-sm text-mm-text-muted max-w-md mx-auto">
                Choose the colleague's <code>.mmproject</code> file. It must be a copy of
                <strong> {title}</strong> — merge lines codings up by shared identity.
              </p>
              {/* #1010 (f) — the limit was enforced at selection and stated nowhere. */}
              <UploadLimitNote noun="project files" maxBytes={MAX_PROJECT_FILE_BYTES} />
              {uploadError && (
                // #1012: an ALERT, so a refused file is announced — it was a plain div.
                <div role="alert" className="flex items-start gap-2 max-w-md mx-auto p-3 rounded-md bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-sm text-left">
                  <CircleAlert className="w-4 h-4 flex-none mt-0.5" /><span>{uploadError}</span>
                </div>
              )}
              <input
                ref={uploadRef} type="file" accept={MMPROJECT_ACCEPT} className="hidden"
                // #1012: reset, so choosing the SAME file again after a refusal
                // fires onChange — without it the second attempt did nothing.
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) handleUpload(f) }}
              />
              <div className="flex items-center justify-center gap-2">
                <Button variant="outline" onClick={() => navigate(`/projects/${targetId}/overview`)}>Cancel</Button>
                <Button onClick={() => uploadRef.current?.click()}>Choose file…</Button>
              </div>
            </CardContent>
          </Card>
        )}

        {step === 'confirm' && (
          <ConfirmStep
            title={title}
            mergeCoders={mergeCoders}
            decisions={decisions}
            renames={renames}
            newCoders={newCoders}
            agreement={agreement}
            blocker={blocker}
            continueLabel={hasCodesToReconcile ? 'Continue to codes' : 'Continue to review'}
            onDecision={setDecision}
            onRename={(id, v) => setRenames(prev => ({ ...prev, [id]: v }))}
            onToggleUnarchive={(id, on) => setDecisions(prev => {
              const d = prev[id]
              if (!d || d.action !== 'match') return prev
              return { ...prev, [id]: { ...d, unarchive: on } }
            })}
            onCancel={() => navigate(`/projects/${targetId}/overview`)}
            onContinue={afterConfirm}
          />
        )}

        {step === 'reconcile' && codesLoad.status === 'ready' && (
          <ReconcileStep
            previews={codesPreview}
            localCodes={localCodes}
            decisions={codeDecisions}
            onSetDecision={setCodeDecision}
            onBulk={onBulkCode}
            onBack={() => setStep('confirm')}
            onContinue={() => setStep('review')}
          />
        )}

        {step === 'review' && codesLoad.status === 'ready' && (
          <ReviewStep
            plan={reviewPlan}
            incomingLabel={incomingLabel}
            newCoders={newCoders}
            agreement={agreement}
            additions={additions}
            onBack={() => setStep(hasCodesToReconcile ? 'reconcile' : 'confirm')}
            onMerge={runMerge}
          />
        )}

        {step === 'merging' && <MergingStep fileSizeBytes={file?.size ?? 0} />}

        {step === 'report' && report && (
          <ReportStep
            report={report}
            safetyBackup={safetyBackup}
            targetId={targetId}
            navigate={navigate}
            headingRef={headingRef}
          />
        )}

        {step === 'diverged' && divergence && (
          <DivergedStep
            divergence={divergence}
            onBack={() => navigate(`/projects/${targetId}/overview`)}
            participantsHref={`/projects/${targetId}/participants`}
            headingRef={headingRef}
          />
        )}

        {step === 'unknown' && unknownOutcome && (
          <UnknownOutcomeStep
            sentence={unknownOutcome}
            onBack={() => navigate(`/projects/${targetId}/overview`)}
            headingRef={headingRef}
          />
        )}
      </div>
    </div>
  )
}

// ── Confirm-coders step ──────────────────────────────────────────────────

interface ConfirmStepProps {
  title: string
  mergeCoders: MergeCoderPreview[]
  decisions: Record<number, CoderMappingDecision>
  renames: Record<number, string>
  newCoders: { people: number; models: number }
  /** #1273 — `agreementNote`'s sentence, null until the project's coverage answers. */
  agreement: string | null
  /** #1352 — why Continue is held (an unanswered coder), or null. */
  blocker: string | null
  continueLabel: string
  onDecision: (originalId: number, value: string) => void
  onRename: (originalId: number, value: string) => void
  onToggleUnarchive: (originalId: number, on: boolean) => void
  onCancel: () => void
  onContinue: () => void
}

/** Exported for its test (#1034) — the step is otherwise reached only through a file. */
export function ConfirmStep(p: ConfirmStepProps) {
  if (p.mergeCoders.length === 0) {
    return (
      <Card>
        <CardContent className="py-8 text-center space-y-4">
          <p className="text-sm text-mm-text-muted">
            This file has no coder-attributed work to bring in. Codings will be added under
            their existing attribution.
          </p>
          <div className="flex items-center justify-center gap-2">
            <Button variant="outline" onClick={p.onCancel}>Cancel</Button>
            <Button onClick={p.onContinue}>{p.continueLabel}</Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  // #444's count of the people the merged-in work spans now lives in `agreementNote`
  // (#1273), which also counts the people already coding this project.
  return (
    <div className="space-y-4">
      <p className="text-sm text-mm-text">
        Match each coder in the file to a coder in {p.title}, or add them as a new coder.
        A coder who came from here is matched for you. A coder who only shares a name is
        never matched on your behalf — choose for each one.
      </p>

      <ScrollableTable maxHeight="60vh" className="rounded-md border border-mm-surface-border bg-mm-surface">
        <table className="w-full text-sm border-collapse">
          <caption className="sr-only">Map each coder in the file to a local coder or add as new</caption>
          <thead>
            <tr className="border-b text-left text-mm-text-muted">
              <th scope="col" className="px-3 py-2 font-medium">Coder in file</th>
              <th scope="col" className="px-3 py-2 font-medium">Bring in as</th>
            </tr>
          </thead>
          <tbody>
            {p.mergeCoders.map(c => {
              const d = p.decisions[c.original_id]
              const isCreate = d?.action === 'create'
              const matchedArchived =
                d?.action === 'match' && c.local_match?.id === d.target_user_id && c.local_match.archived
              // 🔴 #1034 — the SERVER's list of coders this one may land on (same kind;
              // for a model, the same configuration). It was the whole roster, so a
              // model could be mapped onto a person — who would then vote with its codes.
              const options = c.match_options
              const machine = isMachineCoder(c)
              const takenNote = nameInUseNote(c)
              const proposal = matchNote(c)
              return (
                <tr key={c.original_id} className="border-b last:border-b-0 align-top">
                  <th scope="row" className="px-3 py-3 font-normal text-left">
                    <div className="flex items-center gap-2">
                      <CoderChip name={c.username} colorSeed={c.original_id} />
                      <span className="font-medium text-mm-text">{c.username}</span>
                    </div>
                    {/* #2017 — a person can bring "fully coded" marks and no coding. */}
                    <div className="mt-1 ml-7 text-xs text-mm-text-muted">{fileCoderWork(c)}</div>
                    {machine && (
                      <div className="mt-1 ml-7 inline-flex items-start gap-1 text-xs text-mm-text-muted">
                        <Bot className="w-3.5 h-3.5 mt-px flex-none" aria-hidden="true" />
                        <span>Machine coder · {describeProvenance(c.machine_provenance)}</span>
                      </div>
                    )}
                    {takenNote && (
                      <p className="mt-1 ml-7 text-xs text-amber-700 dark:text-amber-400 max-w-sm">{takenNote}</p>
                    )}
                    {proposal && (
                      // #1352 — the SAME coder is said plainly; a coder who only shares
                      // the name is said with what a wrong answer would merge into.
                      <p
                        id={`merge-coder-note-${c.original_id}`}
                        className={cn(
                          'mt-1 ml-7 inline-flex items-start gap-1 text-xs max-w-sm',
                          c.local_match?.basis === 'name' ? 'text-amber-700 dark:text-amber-400' : 'text-mm-text-muted',
                        )}
                      >
                        {c.local_match?.basis === 'name' && <TriangleAlert className="w-3.5 h-3.5 mt-px flex-none" aria-hidden="true" />}
                        <span>{proposal}</span>
                      </p>
                    )}
                  </th>
                  <td className="px-3 py-3">
                    <Select value={d ? decisionToValue(d) : ''} onValueChange={v => p.onDecision(c.original_id, v)}>
                      {/* #913: `combobox` is not a name-from-content role, so the
                          trigger announced only its value — eight nameless
                          "Map to …" comboboxes on the step that decides
                          attribution. Named from the FILE coder (the row header's
                          stable string), never from the chosen value. */}
                      <SelectTrigger className="w-full max-w-xs" aria-label={`Bring in ${c.username} as`}
                        aria-describedby={proposal ? `merge-coder-note-${c.original_id}` : undefined}
                      >
                        <SelectValue placeholder="Choose…" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="create">Add as new coder</SelectItem>
                        {options.map(lc => (
                          <SelectItem key={lc.id} value={`match:${lc.id}`}>
                            Map to {lc.username}{'archived' in lc && lc.archived ? ' (archived)' : ''}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {isCreate && (
                      <div className="mt-2 space-y-1">
                        <div className="inline-flex items-center gap-1 text-xs text-mm-text-muted">
                          <Sparkles className="w-3 h-3" aria-hidden="true" /> Joins this project as a new coder
                        </div>
                        <Input
                          aria-label={`New coder name for ${c.username}`}
                          className="h-8 max-w-xs"
                          // #1034 — the name the import will actually give it when
                          // this one is taken by a coder it may not land on.
                          defaultValue={c.name_in_use?.new_username ?? c.create_username}
                          onChange={e => p.onRename(c.original_id, e.target.value)}
                        />
                      </div>
                    )}

                    {matchedArchived && (
                      <label className="mt-2 flex items-center gap-2 text-xs text-mm-text-muted cursor-pointer">
                        <Checkbox
                          checked={d?.action === 'match' ? !!d.unarchive : false}
                          onCheckedChange={on => p.onToggleUnarchive(c.original_id, on === true)}
                          aria-label={`Un-archive ${c.local_match?.username} on merge`}
                        />
                        Un-archive this coder (they're archived here)
                      </label>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </ScrollableTable>

      {/* The tooltip counts PEOPLE, as the sentence beside it has since #1034 —
          it still said "two coders" / "every coder", so a model read as a
          voter here (a11y-name-sweep run 9). */}
      <div className="inline-flex items-center gap-1.5 text-xs text-mm-text-muted" title="Consensus + agreement (IRR) need at least two people who have coded. A model coder is compared on the Model comparison tab and never counts toward them.">
        <Info className="w-3.5 h-3.5 flex-none" aria-hidden="true" />
        {p.agreement}
        {p.newCoders.models > 0 && ` ${p.newCoders.models} new model coder${p.newCoders.models === 1 ? '' : 's'} — compared on the Model comparison tab, never in agreement figures.`}
      </div>

      {p.blocker && (
        <p id="merge-coders-blocker" className="text-sm text-amber-700 dark:text-amber-400 text-right">{p.blocker}</p>
      )}
      <div className="flex items-center justify-end gap-2 pt-2">
        <Button variant="outline" onClick={p.onCancel}>Cancel</Button>
        {/* #965 — aria-disabled + the handler's own guard, never `disabled` (it blurs). */}
        <Button
          aria-disabled={p.blocker ? true : undefined}
          aria-describedby={p.blocker ? 'merge-coders-blocker' : undefined}
          onClick={() => { if (!p.blocker) p.onContinue() }}
        >
          {p.continueLabel} <ArrowRight className="w-4 h-4 ml-1.5" />
        </Button>
      </div>
    </div>
  )
}

// ── Reconcile-codes step (J3-2b) ─────────────────────────────────────────────

/** The bulk toolbar. "Collapse near-exact matches" was "Collapse exact matches",
 *  over a 95% bar while the row note said "Exact" only from 99% (#1763 IW-16). */
const BULK_BUTTONS: { action: BulkCodeAction; label: string }[] = [
  { action: 'new', label: 'Add all as new' },
  { action: 'collapse', label: 'Collapse near-exact matches' },
  { action: 'link', label: 'Link close matches' },
]

interface ReconcileStepProps {
  previews: MergeCodePreview[]
  localCodes: LocalCodeLite[]
  decisions: Record<string, CodeMappingDecision>
  onSetDecision: (uuid: string, d: CodeMappingDecision) => void
  onBulk: (action: BulkCodeAction) => void
  onBack: () => void
  onContinue: () => void
}

/** Exported for its render test (#1763 IW-15/16), as `ConfirmStep` is. */
export function ReconcileStep(p: ReconcileStepProps) {
  const summary = codeDecisionSummary(p.decisions)
  const confidentCount = p.previews.filter(pr => bestCandidate(pr)?.confident).length

  // Resolve the target a collapse/link should default to when its action is chosen.
  const resolveTarget = (pr: MergeCodePreview, current?: CodeMappingDecision): number | undefined => {
    if (current && current.action !== 'new') return current.target_code_id
    return bestCandidate(pr)?.code_id ?? p.localCodes[0]?.id
  }
  const localName = (id: number) => p.localCodes.find(c => c.id === id)?.name ?? ''

  const setAction = (pr: MergeCodePreview, action: 'new' | 'collapse' | 'link') => {
    if (action === 'new') return p.onSetDecision(pr.uuid, { action: 'new' })
    const target = resolveTarget(pr, p.decisions[pr.uuid])
    if (target == null) return
    p.onSetDecision(pr.uuid, action === 'collapse'
      ? { action: 'collapse', target_code_id: target }
      : { action: 'link', target_code_id: target, combined_label: combinedLabel(localName(target), pr.name) })
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-mm-text">
        {p.previews.length} code{p.previews.length === 1 ? '' : 's'} in the file {p.previews.length === 1 ? "isn't" : "aren't"} in
        your codebook. For each, add it as new, collapse it into one of yours, or link it
        (keep both, grouped). Default is <strong>Add as new</strong>.
      </p>

      {/* Bulk toolbar */}
      <div className="flex items-center justify-between flex-wrap gap-2 rounded-md border border-mm-surface-border bg-mm-surface-hover px-3 py-2">
        <span className="text-xs text-mm-text-muted">
          <strong className="text-mm-text">{p.previews.length}</strong> to decide
          {/* #1763 (review): "close name matches" counted the exact and near-exact
              rows too, while the row notes now keep "close" for 70–94%. */}
          {confidentCount > 0 && <> · <strong className="text-mm-text">{confidentCount}</strong> with a name match</>}
        </span>
        <div className="flex items-center gap-2">
          {BULK_BUTTONS.map(({ action, label }) => {
            const blocked = bulkCodeTargets(action, p.previews, p.decisions).length === 0
            const reason = BULK_CODE_BLOCKED[action]
            // #1763 IW-15/16: a bulk button that would change no row says so
            // instead of doing nothing (*Add all as new* on arrival, when every
            // row already is). The FOCUSABLE arm of `modeDisabledProps`, not a
            // native `disabled`: pressing one can make its own target set empty,
            // and Chrome blurs a focused button that becomes disabled (#1407).
            // The reason is in the NAME for a reader and in a hover title for the
            // eye — on the aria-hidden text, never the button, whose title Chrome
            // would expose as a description repeating the name (#1261's rule).
            return (
              <Button
                key={action}
                variant="outline"
                size="sm"
                className={MODE_DISABLED_CLASS}
                {...modeDisabledProps<HTMLButtonElement>({
                  label,
                  blockedReason: blocked ? reason : null,
                  onActivate: () => p.onBulk(action),
                })}
              >
                <span aria-hidden="true" title={blocked ? `${reason[0].toUpperCase()}${reason.slice(1)}.` : undefined}>
                  {label}
                </span>
              </Button>
            )
          })}
        </div>
      </div>

      <ScrollableTable maxHeight="56vh" className="rounded-md border border-mm-surface-border bg-mm-surface">
        <table className="w-full text-sm border-collapse">
          <caption className="sr-only">Reconcile each divergent code: add as new, collapse, or link</caption>
          <thead>
            <tr className="border-b text-left text-mm-text-muted">
              <th scope="col" className="px-3 py-2 font-medium w-1/2">Code from the file</th>
              <th scope="col" className="px-3 py-2 font-medium">What should happen to it</th>
            </tr>
          </thead>
          <tbody>
            {p.previews.map(pr => {
              const d = p.decisions[pr.uuid]
              const action = d?.action ?? 'new'
              const best = bestCandidate(pr)
              const pct = best ? namePercent(best.similarity) : 0
              const target = d && d.action !== 'new' ? d.target_code_id : undefined
              // candidates first (ranked), then the rest of the codebook.
              const candIds = new Set(pr.candidates.map(c => c.code_id))
              const others = p.localCodes.filter(c => !candIds.has(c.id))
              return (
                <tr key={pr.uuid} className="border-b last:border-b-0 align-top">
                  {/* Code from file */}
                  <th scope="row" className="px-3 py-3 font-normal text-left">
                    <div className="flex items-start gap-2">
                      <Dot color={pr.color} />
                      <div>
                        <span className="font-medium text-mm-text">{pr.name}</span>
                        {pr.description && <div className="text-xs text-mm-text-muted mt-0.5 max-w-[42ch]">{pr.description}</div>}
                        <div className="text-xs text-mm-text-faint mt-1 font-mono">
                          {codings(pr.file_app_count)}
                          {pr.magnitude_scale && <> · rated {scaleRange(pr.magnitude_scale)}</>}
                        </div>
                        {best && best.confident ? (
                          <div className="mt-1.5 inline-flex items-start gap-1 text-xs text-primary">
                            <Sparkles className="w-3.5 h-3.5 flex-none mt-px" aria-hidden="true" />
                            <span>
                              {/* #1763 IW-16: the words the bulk buttons use. */}
                              {nameMatchKind(best.similarity) === 'exact'
                                ? <><strong>Exact name match</strong> — your “{best.name}”.</>
                                : <><strong>{nameMatchKind(best.similarity) === 'near-exact' ? 'Near-exact' : 'Close'} name match</strong> — your “{best.name}” ({pct}% of characters).</>}
                              {' '}Consider Collapse or Link.
                            </span>
                          </div>
                        ) : (
                          <div className="mt-1.5 text-xs text-mm-text-faint">No close name match — staying “new”.</div>
                        )}
                      </div>
                    </div>
                  </th>

                  {/* Decision: action toggle + target */}
                  <td className="px-3 py-3">
                    <div className="inline-flex rounded-md border border-mm-surface-border overflow-hidden" role="group" aria-label={`Action for ${pr.name}`}>
                      {(['new', 'collapse', 'link'] as const).map(a => (
                        <button
                          key={a}
                          type="button"
                          aria-pressed={action === a}
                          onClick={() => setAction(pr, a)}
                          className={cn(
                            'px-3 py-1.5 text-xs font-medium border-r border-mm-surface-border last:border-r-0',
                            action === a ? 'bg-primary text-primary-foreground' : 'text-mm-text hover:bg-mm-surface-hover',
                          )}
                        >
                          {a === 'new' ? 'Add as new' : a === 'collapse' ? 'Collapse' : 'Link'}
                        </button>
                      ))}
                    </div>

                    {action !== 'new' && (
                      <div className="mt-2 flex items-center gap-2 text-xs text-mm-text-muted">
                        <span>{action === 'collapse' ? 'into:' : 'with:'}</span>
                        <Select
                          value={target != null ? String(target) : ''}
                          onValueChange={v => {
                            const tid = parseInt(v)
                            p.onSetDecision(pr.uuid, action === 'collapse'
                              ? { action: 'collapse', target_code_id: tid }
                              : { action: 'link', target_code_id: tid, combined_label: combinedLabel(localName(tid), pr.name) })
                          }}
                        >
                          <SelectTrigger className="h-8 w-56"><SelectValue placeholder="Choose a code…" /></SelectTrigger>
                          <SelectContent>
                            {pr.candidates.length > 0 && (
                              <SelectGroup>
                                <SelectLabel>Closest by name</SelectLabel>
                                {pr.candidates.map(c => (
                                  <SelectItem key={c.code_id} value={String(c.code_id)}>
                                    {c.name} · name {namePercent(c.similarity)}%
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            )}
                            {others.length > 0 && (
                              <SelectGroup>
                                <SelectLabel>All your codes</SelectLabel>
                                {others.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                              </SelectGroup>
                            )}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {/* #869: say BEFORE the merge when ratings will cross scales. A
                        collapse re-points the file code's applications onto the
                        target; a link keeps both codes but groups them, and the
                        α table keys ratings by the RAW code — so the note is for
                        collapse, where the crossing actually happens. */}
                    {action === 'collapse' && target != null && (() => {
                      const local = pr.candidates.find(c => c.code_id === target)?.magnitude_scale
                        ?? p.localCodes.find(c => c.id === target)?.magnitude_scale
                      const note = describeScaleCrossing(
                        { name: pr.name, scale: pr.magnitude_scale },
                        { name: localName(target), scale: local },
                      )
                      return note ? (
                        <p className="mt-2 text-xs text-amber-700 dark:text-amber-400" role="note">
                          {note}{' '}Out-of-range ratings are flagged for reconciliation, not imported as ratings.
                        </p>
                      ) : null
                    })()}

                    {action === 'link' && d?.action === 'link' && (
                      <div className="mt-2 space-y-1">
                        <label className="text-xs text-mm-text-muted" htmlFor={`label-${pr.uuid}`}>Group name (stats run on the group)</label>
                        <Input
                          id={`label-${pr.uuid}`}
                          className="h-8 w-72"
                          value={d.combined_label ?? ''}
                          onChange={e => p.onSetDecision(pr.uuid, { ...d, combined_label: e.target.value })}
                        />
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </ScrollableTable>

      <p className="text-xs text-mm-text-muted">
        Match % compares the code <strong>names only</strong> (character similarity) — not how
        or where each code was applied. It's a hint for finding the same concept, never a claim
        that the coding agrees. Each bulk button acts on matches at least as close as its name:
        Collapse on near-exact and exact names (≥{Math.round(MERGE_COLLAPSE_BAR * 100)}%, since it
        removes a code), Link on every match of {Math.round(MERGE_LINK_BAR * 100)}% or more. Both act
        only on codes still set to Add as new; <em>Add all as new</em> resets every code.
      </p>

      <div className="flex items-center justify-between gap-2 pt-1">
        <Button variant="outline" onClick={p.onBack}><ArrowLeft className="w-4 h-4 mr-1.5" /> Back</Button>
        <span className="text-xs text-mm-text-muted">
          {summary.newCount} new · {summary.collapsed} collapsed · {summary.linked} linked
        </span>
        <Button onClick={p.onContinue}>Continue to review <ArrowRight className="w-4 h-4 ml-1.5" /></Button>
      </div>
    </div>
  )
}

// ── Review step (J3-2b provenance matrix) ────────────────────────────────────

function MergeReviewCell({ side }: { side: MergeReviewRow['local'] | MergeReviewRow['incoming'] }) {
  if (!side) return <span className="text-mm-text-faint">—</span>
  const status = 'status' in side ? side.status : undefined
  return (
    <span className="inline-flex items-center gap-2">
      <Dot color={side.color} />
      <span className={cn(status === 'removed' && 'line-through text-mm-text-muted decoration-amber-600')}>{side.name}</span>
      {status === 'new' && <span className="text-[11px] font-semibold text-primary">✚ new</span>}
      {status === 'removed' && <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">folded in</span>}
    </span>
  )
}

function ReviewStep({ plan, incomingLabel, newCoders, agreement, additions, onBack, onMerge }: {
  plan: MergeReviewRow[]
  incomingLabel: string
  newCoders: { people: number; models: number }
  agreement: string | null
  /** #1190 (D15) — what the merge also adds; null from a server that predates it. */
  additions: MergeAdditions | null
  onBack: () => void
  onMerge: () => void
}) {
  const changed = plan.filter(r => r.kind !== 'unchanged').length
  const adds = additions ? mergeAdditionsLines(additions) : null
  return (
    <div className="space-y-4">
      <p className="text-sm text-mm-text">
        Here's how your codebook will look after merging — read each row left to right.
        {changed > 0 ? ` ${changed} code${changed === 1 ? '' : 's'} change; ` : ' No codes change; '}
        {newCoders.people > 0
          ? `${newCoders.people} new ${newCoders.people === 1 ? 'person' : 'people'}`
          : 'no new people'}
        {newCoders.models > 0
          ? `; ${newCoders.models} new model coder${newCoders.models === 1 ? '' : 's'} (never in agreement stats).`
          : '.'}
        {/* #1273 — "turns on agreement stats" is decided against who already codes here. */}
        {agreement && ` ${agreement}`}
      </p>

      {/* How to read */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-mm-text-muted">
        {/* #945 — "—" is EVERY row when the two codebooks agree, and it was the
            one marker the legend did not define, so the busiest reading of the
            table ("the file contains nothing") was the wrong one. It is correct:
            `buildMergePlan` sets `incoming: null` for a code the file does not
            change. */}
        <span className="inline-flex items-center gap-1"><span className="font-medium">—</span> unchanged — the file brings nothing new for this code</span>
        <span className="inline-flex items-center gap-1"><Link2 className="w-3.5 h-3.5 text-mm-blue" /> linked — kept both, grouped (stats run on the group)</span>
        <span className="inline-flex items-center gap-1"><span className="text-primary font-semibold">✚ new</span> added</span>
        <span className="inline-flex items-center gap-1"><span className="line-through decoration-amber-600">folded in</span> = removed, merged into another code</span>
      </div>

      <ScrollableTable maxHeight="56vh" className="rounded-md border border-mm-surface-border bg-mm-surface">
        <table className="w-full text-sm border-collapse">
          <caption className="sr-only">How each source code resolves into the merged codebook</caption>
          <thead>
            <tr className="border-b text-left text-mm-text-muted bg-mm-surface-hover">
              <th scope="col" className="px-3 py-2 font-medium w-[29%]">Your codebook</th>
              <th scope="col" className="px-3 py-2 font-medium w-[29%]">{incomingLabel}</th>
              <th scope="col" className="px-3 py-2 font-semibold text-primary border-l-2 border-primary bg-emerald-100/60 dark:bg-emerald-900/25">
                → Merged codebook
              </th>
            </tr>
          </thead>
          <tbody>
            {plan.map((r, i) => (
              <tr key={i} className="border-b last:border-b-0 align-middle">
                <td className="px-3 py-2.5"><MergeReviewCell side={r.local} /></td>
                <td className="px-3 py-2.5"><MergeReviewCell side={r.incoming} /></td>
                <td className="px-3 py-2.5 border-l-2 border-primary bg-emerald-50/70 dark:bg-emerald-900/15">
                  {r.kind === 'link-group' ? (
                    <div>
                      <span className="inline-flex items-center gap-2 font-medium text-mm-blue-text">
                        <Dot color={r.finalColor} ring /> <Link2 className="w-3.5 h-3.5" aria-hidden="true" /> {r.finalName}
                      </span>
                      <div className="text-[11px] text-mm-text-muted mt-0.5 ml-6">linked group · agreement runs here</div>
                    </div>
                  ) : r.kind === 'new' ? (
                    <div>
                      <span className="inline-flex items-center gap-2 font-medium text-primary"><Dot color={r.finalColor} ring /> {r.finalName}</span>
                      <div className="text-[11px] text-mm-text-muted mt-0.5 ml-[18px]">new code</div>
                    </div>
                  ) : r.kind === 'collapse-target' ? (
                    <div>
                      <span className="inline-flex items-center gap-2 font-medium text-mm-text"><Dot color={r.finalColor} ring /> {r.finalName}</span>
                      <div className="text-[11px] text-mm-text-muted mt-0.5 ml-[18px]">absorbed a duplicate</div>
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-2 font-medium text-mm-text"><Dot color={r.finalColor} ring /> {r.finalName}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTable>

      {/* #1190 (D15) — what ELSE arrives. A plain delete leaves no trace until 1.5.9,
          so an older copy brings a deleted source, record or quote back silently; the
          names are what let a researcher recognise one. Absent (no section) when the
          server sent no preview; a withdrawn person is only ever counted. */}
      {adds && (
        <section aria-labelledby="merge-additions-heading" className="space-y-2 rounded-md border border-mm-surface-border bg-mm-surface p-3">
          <h3 id="merge-additions-heading" className="text-sm font-medium text-mm-text">Also added from the file</h3>
          {adds.lead ? (
            <>
              <p className="text-sm text-mm-text-muted">{adds.lead}</p>
              <ul className="list-disc pl-5 space-y-1 text-sm text-mm-text break-words">
                {adds.lines.map(line => <li key={line}>{line}</li>)}
              </ul>
            </>
          ) : (
            <p className="text-sm text-mm-text-muted">{MERGE_ADDS_NOTHING}</p>
          )}
          {adds.withdrawn && <p className="text-sm text-mm-text-muted">{adds.withdrawn}</p>}
        </section>
      )}

      <p className="text-xs text-mm-text-faint">A safety backup of your project is saved before merging.</p>

      <div className="flex items-center justify-between gap-2 pt-1">
        <Button variant="outline" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1.5" /> Back</Button>
        <Button onClick={onMerge}><GitMerge className="w-4 h-4 mr-1.5" /> Merge into my project</Button>
      </div>
    </div>
  )
}

// ── Report step ────────────────────────────────────────────────────────────

function ReportStep({ report, safetyBackup, targetId, navigate, headingRef }: {
  report: MergeReport
  safetyBackup: string | null
  targetId: number
  navigate: (to: string) => void
  headingRef?: React.Ref<HTMLHeadingElement>
}) {
  // The rows and their zero / non-zero rules live in `lib/merge-report-rows.ts` (#35,
  // #869 (c), and #1190's withdrawn and re-inserted-unlinked counts — never a name).
  const rows = mergeReportRows(report)
  const notes = mergeReportNotes(report)
  return (
    <Card>
      <CardContent className="py-6 space-y-4">
        <div className="flex items-center gap-2 text-mm-text">
          <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">
            <Check className="w-4 h-4" />
          </span>
          {/* #935 — focus lands here when the step opens; it is already the
              thing that says what happened. */}
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-medium scroll-mt-24">Merge complete</h2>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm max-w-md">
          {rows.map(([label, n]) => (
            <div key={label} className="contents">
              <dt className="text-mm-text-muted">{label}</dt>
              <dd className="text-right font-medium text-mm-text tabular-nums">{n.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
        {notes.map(sentence => (
          <p key={sentence} className="text-sm text-mm-text-muted max-w-xl">{sentence}</p>
        ))}
        {/* The snapshot has always been taken and was never NAMED — so a researcher
            who wanted to go back had to guess at a file they had never been told
            about. It is a `.mmproject`, so it comes back through Import — NOT through
            Restore from Backup. #919: the backup folder is not somewhere a researcher
            can reach, so the copy is listed (with a Download) under Settings › Backup
            & Data; say where, or "import that file" names a file nobody can find. */}
        {safetyBackup ? (
          <p className="text-xs text-mm-text-faint">
            A safety copy of this project was saved before merging, as{' '}
            {/* `break-all`: the name is one ~40-char token with no spaces, and this
                paragraph has to survive the 640x360 viewport a 1280x720 window has at
                200% zoom (#717/#718). */}
            <span className="font-mono text-mm-text-muted break-all">{safetyBackup}</span>. To go
            back to it, download it from Settings › Backup & Data, import it, and choose
            “Overwrite my copy”.
          </p>
        ) : (
          <p className="text-xs text-mm-text-faint">A safety backup of your project was saved before merging.</p>
        )}
        <div className="flex items-center gap-2 pt-1">
          <Button onClick={() => navigate(`/projects/${targetId}/analysis/qualitative`)}>
            <Users className="w-4 h-4 mr-1.5" /> Review coders &amp; agreement
          </Button>
          <Button variant="outline" onClick={() => navigate(`/projects/${targetId}/overview`)}>Done</Button>
        </div>
      </CardContent>
    </Card>
  )
}

// ── Divergence-refusal step (segmentation; codebook is handled by reconcile) ──

/**
 * One heading per refusal the gate can raise.
 *
 * `satisfies Record<MergeDivergenceKind, string>` is the point of this constant: it
 * makes a new backend `kind` a COMPILE ERROR here. Before #694 the headings were a
 * ternary chain ending in the codebook branch, so an unhandled kind rendered
 * "codebooks differ" above an empty list — a wrong diagnosis with a remedy that could
 * not work. Do not collapse this back into a chain with a fall-through default.
 */
const DIVERGENCE_TITLE = {
  segmentation: "Can't merge yet — segmentation differs",
  segmentation_freeze: "Can't merge yet — one side's clips are frozen",
  codebook: "Can't merge yet — codebooks differ",
  segment_text: "Can't merge yet — the text was edited",
  withdrawal: "Can't merge yet — this copy records a withdrawal",
} satisfies Record<MergeDivergenceKind, string>

function withdrawnPeople(n: number): string {
  return n === 1 ? '1 participant' : `${n} participants`
}

function DivergedStep({ divergence, onBack, participantsHref, headingRef }: {
  divergence: MergeDivergenceDetail
  onBack: () => void
  /** #1470 — where the `withdrawal` screen sends the researcher to act. */
  participantsHref: string
  headingRef?: React.Ref<HTMLHeadingElement>
}) {
  return (
    <Card>
      <CardContent className="py-6 space-y-4">
        <div className="flex items-center gap-2 text-mm-text">
          <TriangleAlert className="w-5 h-5 text-amber-600 dark:text-amber-400" />
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-medium scroll-mt-24">{DIVERGENCE_TITLE[divergence.kind]}</h2>
        </div>

        {divergence.kind === 'withdrawal' ? (
          <>
            {/* #1470 (D69–D71) — named by THIS project's own ID: its own record, which
                the Participants page already shows; nothing the file says. */}
            <p className="text-sm text-mm-text-muted">
              The copy you are merging records that {withdrawnPeople(divergence.withdrawn_here?.length ?? 0)}{' '}
              withdrew from the study, and this project still holds their data:
            </p>
            <ul
              aria-label="Participants to withdraw in this project"
              className="text-sm text-mm-text list-disc pl-5 space-y-0.5"
            >
              {(divergence.withdrawn_here ?? []).map(p => <li key={p.participant_id}>{p.identifier}</li>)}
            </ul>
            <p className="text-sm text-mm-text-muted">
              Merging would keep their data here. Withdraw them in this project first, on the{' '}
              <Link to={participantsHref} className="underline">Participants page</Link>, then
              merge the copy again. Nothing has been changed.
            </p>
          </>
        ) : divergence.kind === 'segment_text' ? (
          <>
            <p className="text-sm text-mm-text-muted">
              These sources have the same segments on both sides, but the words inside them
              differ — someone edited the text after the copy was shared. Their codings, and
              any quotes they marked inside a segment, were made against text this project
              does not have, so merging would re-anchor those quotes onto different words.
            </p>
            <ScrollableTable maxHeight="40vh" className="rounded-md border border-mm-surface-border bg-mm-surface">
              <table className="w-full text-sm border-collapse">
                <caption className="sr-only">Sources whose segment text was edited</caption>
                <thead>
                  <tr className="border-b text-left text-mm-text-muted">
                    <th scope="col" className="px-3 py-2 font-medium">Source</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">Segments edited</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">Segments in source</th>
                  </tr>
                </thead>
                <tbody>
                  {(divergence.diverged_sources ?? []).map((s, i) => (
                    <tr key={i} className="border-b last:border-b-0">
                      <th scope="row" className="px-3 py-2 font-normal text-left">{s.name}</th>
                      <td className="px-3 py-2 text-right tabular-nums">{s.changed_segments}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{s.total_segments}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
            <p className="text-sm text-mm-text-muted">
              Decide whose text is correct before merging: re-export from the copy that has the
              correction, or ask for a copy re-exported from this project.
            </p>
          </>
        ) : divergence.kind === 'segmentation_freeze' ? (
          <>
            <p className="text-sm text-mm-text-muted">
              {divergence.diverged_sources?.[0]?.frozen_side === 'local'
                ? 'You froze the clips on these observations after this copy was shared, so the file was coded against an older, open set. Merging would add clips the freeze was meant to settle.'
                : 'This copy froze its clips and yours are still open. Their clips are an agreed set and yours are not, so there is nothing to line them up against.'}
            </p>
            <ul className="text-sm text-mm-text list-disc pl-5 space-y-0.5">
              {(divergence.diverged_sources ?? []).map((s, i) => <li key={i}>{s.name}</li>)}
            </ul>
            <p className="text-sm text-mm-text-muted">
              {divergence.diverged_sources?.[0]?.frozen_side === 'local'
                ? 'Unfreeze to accept their clips as part of an open set, or ask for a copy re-cut against the frozen clips.'
                : 'Freeze to the same clips first, or merge a copy that was cut from yours.'}
            </p>
          </>
        ) : divergence.kind === 'segmentation' ? (
          <>
            <p className="text-sm text-mm-text-muted">
              Merging needs the same segments on both sides so codings line up. These sources were split differently:
            </p>
            <ScrollableTable maxHeight="40vh" className="rounded-md border border-mm-surface-border bg-mm-surface">
              <table className="w-full text-sm border-collapse">
                <caption className="sr-only">Sources whose segmentation diverged</caption>
                <thead>
                  <tr className="border-b text-left text-mm-text-muted">
                    <th scope="col" className="px-3 py-2 font-medium">Source</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">This project</th>
                    <th scope="col" className="px-3 py-2 font-medium text-right">In the file</th>
                  </tr>
                </thead>
                <tbody>
                  {(divergence.diverged_sources ?? []).map((s, i) => (
                    <tr key={i} className="border-b last:border-b-0">
                      <th scope="row" className="px-3 py-2 font-normal text-left">{s.name}</th>
                      <td className="px-3 py-2 text-right tabular-nums">{s.local_segments}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{s.file_segments}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
            <p className="text-sm text-mm-text-muted">
              Re-segment to match (or divide the work without re-splitting), then export the file again.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-mm-text-muted">
              The file has codes that aren't in your codebook and weren't reconciled. Go back and
              decide each one (add as new, collapse, or link), then merge again.
            </p>
            <ul className="text-sm text-mm-text list-disc pl-5 space-y-0.5">
              {(divergence.diverged_codes ?? []).map((name, i) => <li key={i}>{name}</li>)}
            </ul>
          </>
        )}

        <div className="flex items-center pt-1">
          <Button variant="outline" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1.5" /> Back to project</Button>
        </div>
      </CardContent>
    </Card>
  )
}

// ── Unknown-outcome step (#1232) ─────────────────────────────────────────────

/**
 * A merge the client stopped waiting for (a 15-minute timeout, or a dropped
 * connection). The server keeps working once the client gives up, so the merge
 * may have finished, and nothing on this page can tell.
 *
 * 🔴 **Terminal, with no Merge button.** It went back to Review, one press from
 * sending the same decisions again — and a finished merge repeated adds every
 * coder chosen as NEW a second time, with all of their codings (#1246). The only
 * way on is the project, where the researcher can look.
 */
function UnknownOutcomeStep({ sentence, onBack, headingRef }: {
  sentence: string
  onBack: () => void
  headingRef?: React.Ref<HTMLHeadingElement>
}) {
  return (
    <Card>
      <CardContent className="py-6 space-y-4">
        <div className="flex items-center gap-2 text-mm-text">
          <TriangleAlert className="w-5 h-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-medium scroll-mt-24">
            Whether the merge finished is not known
          </h2>
        </div>
        <p className="text-sm text-mm-text-muted">{sentence}</p>
        <div className="flex items-center pt-1">
          <Button variant="outline" onClick={onBack}><ArrowLeft className="w-4 h-4 mr-1.5" /> Back to project</Button>
        </div>
      </CardContent>
    </Card>
  )
}
