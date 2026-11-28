/**
 * Joint display slice 2 (r6, D316) — the guided flow: five SKIPPABLE steps named for the Pillar
 * Integration Process and its extension (Listing · Matching · Checking · Pillar building ·
 * Write-up; mockup `guided-flow.html`). Its rules are `lib/joint-display-guided.ts`.
 *
 * - **Hosted by the PAGE** (`DisplayDialogHost`, D213): a dialog a node view owned would unmount
 *   the moment it mounted. It writes back through `commitDisplay` — the ONE `updateAttributes`
 *   path — and mirrors each write it makes (`write`), so it reads the display as it now is.
 * - **Not a wizard** (L5; Coffey et al. 1996): every step opens at any time, none is locked, no
 *   step is "done". The open step is kept for the page's life only (`useKeptState`, r6-2).
 * - **It suggests nothing** (D169.1, no AI): it lists, places what the researcher places, counts
 *   what is not there yet, and hands the fit and the meta-inference to their existing editors
 *   (`PairFits`, `MetaInferenceEditor` — the open construct's own, over the same kept draft).
 * - **Its body mounts only while open** (`list-load-state.md` §8), and every list it speaks from
 *   is a `listStatus` — a "0 codes on no construct" before the listing answers would be #961.
 * - **Blind** (D175, #1615): the compute and the listing go under the view's own scope
 *   (`displayCoderScope`, handed in, never re-derived), and nothing is asked before it settles;
 *   with no viewer id nothing is asked at all (D361). The variable list is the viewer's, its
 *   rating scores hidden and counted (D279).
 */
import { useId, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { LoadState } from '@/components/LoadStatus'
import { useListLoad } from '@/hooks/useListLoad'
import { useAnalysisScope } from '@/hooks/useAnalysisScope'
import { codesApi, jointDisplayApi, metricsApi } from '@/lib/api'
import type { JointDisplayComputeResponse, JointDisplayRowResult } from '@/lib/api'
import { datasetsWithDemographics } from '@/lib/analysis-column-lists'
import { withheldRatingColumnsNotice } from '@/lib/blind-rating-columns'
import {
  baselineScopeOf, computeRequest, resultStrands, type DisplayCoderScope, type JointDisplay, type JointDisplayRow,
} from '@/lib/joint-display'
import { displayStrands, rowStrands, strandTag } from '@/lib/joint-display-strands'
import {
  bindingFull, codeListing, constructName, constructsFull, displayChecks, listingRequest, placeItem, unplacedCounts,
  variableListing, type ListedItem, type PlacementTarget, type StrandListing,
} from '@/lib/joint-display-guided'
import {
  DISPLAY_NO_VIEWER_TEXT, DISPLAY_NOT_LIVE_TEXT, GUIDED_ALL_PLACED_TEXT, GUIDED_DEBRIEF_TEXT,
  GUIDED_DESCRIPTION, GUIDED_EXPORT_TEXT, GUIDED_NEW_ROW_FULL_OPTION, GUIDED_NEW_ROW_OPTION, GUIDED_NO_CHECKS_TEXT,
  GUIDED_NOTHING_LISTED_TEXT, GUIDED_ON_NO_ROW_TEXT, GUIDED_PLACE_BUTTON,
  GUIDED_PLACE_PROMPT, GUIDED_REPORT_BUTTON, GUIDED_REPORT_SHOWN_TEXT, GUIDED_STEPS, GUIDED_TITLE,
  guidedCodesScopeText, guidedObservationScopeText, guidedVariablesScopeText,
  guidedPlaceFullOption, guidedPlaceLabel, guidedTargetLabel, guidedUnplacedText, notMeasuredText, type GuidedStepKey,
} from '@/lib/joint-display-vocabulary'
import { NO_GROUPING_TEXT, unavailableGroupsText } from '@/lib/joint-display-report'
import { MetaInferenceEditor, PairFits } from './ConstructDetail'
import {
  commitDisplay, showDisplayView, storedView, useKeptState, viewKeptKey, type DisplayView,
} from './display-store'
import { atOrBefore, landAfterPress } from './focus-landing'

export interface GuidedFlowProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: number
  displayKey: string
  /** The display when the flow opened; the flow then mirrors every write it makes. */
  initial: JointDisplay
  /** The view's compute scope (null = no viewer while blind, D361) and whether it has settled. */
  scope: DisplayCoderScope | null
  scopeReady: boolean
  self: number | null
  withholding: boolean
  coderName: (id: number) => string | null
}

export default function GuidedFlow(props: GuidedFlowProps) {
  const { open, onOpenChange } = props
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* A FIXED height: the steps differ in length, and a dialog sized to its content moved the
          tab bar under the pointer at every step (driven, 2026-11-24e). */}
      <DialogContent className="sm:max-w-[760px] h-[90vh] max-h-[90vh] flex flex-col gap-0 p-0">
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-mm-border-subtle">
          <DialogTitle>{GUIDED_TITLE}</DialogTitle>
          <DialogDescription>{GUIDED_DESCRIPTION}</DialogDescription>
        </DialogHeader>
        {open && <GuidedBody {...props} />}
      </DialogContent>
    </Dialog>
  )
}

function GuidedBody({
  onOpenChange, projectId, displayKey, initial, scope, scopeReady, self, withholding, coderName,
}: GuidedFlowProps) {
  const [display, setDisplay] = useState<JointDisplay>(initial)
  // r6-2: the open step, for the page's life only — nothing in the document.
  const [step, setStep] = useKeptState<GuidedStepKey>(`jd-guided-step:${displayKey}`, () => 'listing')
  // #1827 (d): the display's Compact | Report choice, through the key its own switch writes — so
  // Write-up offers *Open the Report view* only where it would change something.
  const [view] = useKeptState<DisplayView>(viewKeptKey(displayKey), () => storedView(displayKey))

  /** Every write: one transaction on the LIVE node (`commitDisplay`), then mirrored here. */
  const write = (update: (d: JointDisplay) => JointDisplay) => {
    let next: JointDisplay | null = null
    const live = commitDisplay(displayKey, d => (next = update(d)))
    if (!live || next == null) { toast.error(DISPLAY_NOT_LIVE_TEXT); return }
    setDisplay(next)
  }
  const changeRow = (rowKey: string, patch: Partial<JointDisplayRow>) =>
    write(d => ({ ...d, rows: d.rows.map(r => (r.key === rowKey ? { ...r, ...patch } : r)) }))

  // The display's own numbers — the Compact view's query and key, so an open view makes it a cache read.
  const request = useMemo(() => computeRequest(display, scope), [display, scope])
  const computeQuery = useQuery({
    queryKey: ['joint-display', projectId, request],
    queryFn: () => jointDisplayApi.compute(projectId, request!),
    enabled: request != null && scopeReady,
    staleTime: 60_000,
    refetchOnWindowFocus: false,  // #1679 D369 — the view's key; an observer here would bring it back
  })
  // r6-4: the candidate codes (the builder's: active, not universal) and the listing compute.
  const codesQuery = useQuery({ queryKey: ['codes', projectId], queryFn: () => codesApi.list(projectId) })
  const codeIds = useMemo(
    () => (codesQuery.data?.codes ?? []).filter(c => c.is_active && !c.is_universal).map(c => c.id),
    [codesQuery.data],
  )
  const listingReq = useMemo(
    () => (codesQuery.data ? listingRequest(display, scope, codeIds) : null), [display, scope, codeIds, codesQuery.data],
  )
  const listingQuery = useQuery({
    queryKey: ['joint-display-listing', projectId, listingReq],
    queryFn: () => jointDisplayApi.compute(projectId, listingReq!),
    enabled: listingReq != null && scopeReady,
    staleTime: 60_000,
    refetchOnWindowFocus: false,  // #1679 D369 — the heaviest read here (34–52 s on plaintext D12)
  })
  // #1615 D279: the viewer's variable list (the builder's read, key and wait).
  const { coderScope, scopeKey, scopeReady: columnsReady } = useAnalysisScope(projectId)
  const columnsQuery = useQuery({
    queryKey: ['analysis-columns', projectId, scopeKey],
    queryFn: () => metricsApi.analysisColumns(projectId, coderScope),
    enabled: columnsReady,
    staleTime: 60_000,
  })

  // Each claim waits for the lists it rests on (`list-load-state.md` §6): the code listing on the
  // codes AND the listing compute — a display with no code strand or no candidate code asks no
  // listing (`listingReq` null), which is an answer, not a wait; the variables on the column list.
  const hasCodeStrand = displayStrands(display).some(s => s.kind !== 'variables')
  const listingLoad = useListLoad(codesQuery, listingQuery)
  const codesOnlyLoad = useListLoad(codesQuery)
  // A listing not asked is decided FIRST (§1): no code strand, no candidate code — an answer — or
  // the codes not answered yet, whose wait or failure is the codes list's alone (its Retry must
  // not refetch the disabled listing, whose request is null: a stray 422, 2026-11-24e review).
  const codesListLoad = !hasCodeStrand || listingReq == null ? codesOnlyLoad : listingLoad
  const columnsLoad = useListLoad(columnsQuery)
  const computeLoad = useListLoad(computeQuery)

  const codeListings: StrandListing[] = listingQuery.data ? codeListing(display, listingQuery.data) : []
  const datasets = useMemo(() => datasetsWithDemographics(columnsQuery.data), [columnsQuery.data])
  const variableListings: StrandListing[] = columnsQuery.data ? variableListing(display, datasets) : []
  const listings = [...codeListings, ...variableListings]
  // The disabled cases FIRST (`list-load-state.md` §1/§7), each in its own words: no grouping
  // variable (an import can null it, D202), or blind with no viewer id (D361) — nothing is asked,
  // so nothing may read "loading" or "0"; then the server's own (no group values: the groups
  // could not be formed, so no strand has material to list — the Compact view's sentence).
  const answered = computeQuery.data ?? listingQuery.data
  const unavailable = display.group_by_column_id == null ? NO_GROUPING_TEXT
    : scope == null ? DISPLAY_NO_VIEWER_TEXT
    : answered?.unavailable_reason ? unavailableGroupsText(answered)
    : null
  // (No `unavailable` test here: the render gate below hides every step that reads it — #941.)
  const allListed = codesListLoad.status === 'ready' && columnsLoad.status === 'ready'
  const viewer = baselineScopeOf(scope)

  const place = (target: PlacementTarget, strandKey: string, item: ListedItem) => write(d => placeItem(d, target, strandKey, item))

  return (
    <>
      <Tabs value={step} onValueChange={v => setStep(v as GuidedStepKey)} className="flex-1 min-h-0 flex flex-col">
        {/* #1030: labels never wrap, the bar scrolls sideways at 640 px, never the page. */}
        <TabsList aria-label="Steps" className="mx-5 mt-3 flex-none justify-start overflow-x-auto overflow-y-hidden max-w-[calc(100%-2.5rem)]">
          {GUIDED_STEPS.map((s, i) => (
            <TabsTrigger key={s.key} value={s.key} className="flex-none whitespace-nowrap">{i + 1} · {s.label}</TabsTrigger>
          ))}
        </TabsList>
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 text-sm">
          {GUIDED_STEPS.map(s => (
            <TabsContent key={s.key} value={s.key} className="space-y-3 mt-0">
              <p className="text-xs text-mm-text-muted">{s.help}</p>
              {unavailable && s.key !== 'writeup' ? <p className="text-mm-text-muted">{unavailable}</p> : <>
              {s.key === 'listing' && (
                <ListingStep listings={listings} codesLoad={codesListLoad} columnsLoad={columnsLoad} allListed={allListed}
                  yoursOnly={scope?.coderIds != null} />
              )}
              {s.key === 'matching' && (
                <MatchingStep display={display} listings={listings} codesLoad={codesListLoad} columnsLoad={columnsLoad}
                  computeLoad={computeLoad} result={computeQuery.data} onPlace={place} />
              )}
              {s.key === 'checking' && (
                <CheckingStep display={display} computeLoad={computeLoad} result={computeQuery.data} viewer={viewer}
                  codesLoad={codesListLoad} columnsLoad={columnsLoad} unplaced={allListed ? unplacedCounts(listings) : null} />
              )}
              {s.key === 'pillar' && (
                <PillarStep display={display} computeLoad={computeLoad} result={computeQuery.data} displayKey={displayKey}
                  scope={scope} self={self} withholding={withholding} coderName={coderName} onChangeRow={changeRow} />
              )}
              {s.key === 'writeup' && (
                <div className="space-y-2">
                  {view === 'report' ? <p className="text-mm-text">{GUIDED_REPORT_SHOWN_TEXT}</p> : (
                    <Button type="button" onClick={() => { showDisplayView(displayKey, 'report'); onOpenChange(false) }}>
                      {GUIDED_REPORT_BUTTON}
                    </Button>
                  )}
                  <p className="text-xs text-mm-text-muted">{GUIDED_EXPORT_TEXT}</p>
                </div>
              )}
              </>}
            </TabsContent>
          ))}
        </div>
      </Tabs>
      <DialogFooter className="px-5 py-3 border-t border-mm-border-subtle">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
      </DialogFooter>
    </>
  )
}

type Load = ReturnType<typeof useListLoad>

/** #1827 (a)(b): what a strand's list holds — over which datasets, and whose coding it counts. */
function scopeText(l: StrandListing, yoursOnly: boolean): string {
  if (l.kind === 'variables') return guidedVariablesScopeText(!!l.everyDataset, !!l.namedByDataset)
  if (l.kind === 'observation_codes') return guidedObservationScopeText(yoursOnly)
  return guidedCodesScopeText(yoursOnly)
}

function ListingStep({ listings, codesLoad, columnsLoad, allListed, yoursOnly }: {
  listings: StrandListing[]; codesLoad: Load; columnsLoad: Load; allListed: boolean
  /** The listing counts the viewer's coding alone (blind mode, `scope.coderIds`). */
  yoursOnly: boolean
}) {
  const counts = allListed ? unplacedCounts(listings) : null
  return (
    <div className="space-y-4">
      {/* r6-4: the count speaks only once EVERY list it counts has answered. */}
      {counts && <p className="border-l-2 border-amber-500 pl-2 text-mm-text" data-testid="guided-unplaced">{guidedUnplacedText(counts.codes, counts.variables)}</p>}
      {codesLoad.status !== 'ready' && (
        <LoadState load={codesLoad} loadingLabel="Listing the codes with material…" failedTitle="The codes could not be listed" size="panel" />
      )}
      {columnsLoad.status !== 'ready' && (
        <LoadState load={columnsLoad} loadingLabel="Listing the variables…" failedTitle="The variables could not be listed" size="panel" />
      )}
      {listings.map(l => {
        const id = `guided-list-${l.strandKey}`
        return (
          <section key={l.strandKey} aria-labelledby={id} className="space-y-1">
            <h3 id={id} className="text-xs font-semibold text-mm-text">{l.tag}</h3>
            <p className="text-xs text-mm-text-muted">{scopeText(l, yoursOnly)}</p>
            {l.withheld > 0 && <p className="text-xs text-mm-text-muted">{withheldRatingColumnsNotice(l.withheld)}</p>}
            {l.items.length === 0 ? <p className="text-xs text-mm-text-muted">{GUIDED_NOTHING_LISTED_TEXT}</p> : (
              <ScrollableTable>
                <table className="w-full border-collapse text-[12.5px]">
                  <caption className="sr-only">{l.tag}: what it holds, and the constructs each is on</caption>
                  <thead>
                    <tr className="border-b border-mm-border-medium text-left text-mm-text-secondary">
                      <th scope="col" className="px-2 py-1 font-semibold">{l.kind === 'variables' ? 'Variable' : 'Code'}</th>
                      {l.kind !== 'variables' && <th scope="col" className="px-2 py-1 font-semibold">Coded for</th>}
                      <th scope="col" className="px-2 py-1 font-semibold">On constructs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {l.items.map(it => (
                      <tr key={`${it.kind}-${it.id}`} className="border-b border-mm-border-subtle">
                        <th scope="row" className="px-2 py-1 text-left font-normal text-mm-text">{it.name}</th>
                        {l.kind !== 'variables' && <td className="px-2 py-1 text-mm-text-secondary">{it.used}</td>}
                        <td className={`px-2 py-1 ${it.rows.length ? 'text-mm-text' : 'italic text-mm-orange-text'}`}>
                          {it.rows.length ? it.rows.join(', ') : GUIDED_ON_NO_ROW_TEXT}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollableTable>
            )}
          </section>
        )
      })}
    </div>
  )
}

function MatchingStep({ display, listings, codesLoad, columnsLoad, computeLoad, result, onPlace }: {
  display: JointDisplay; listings: StrandListing[]; codesLoad: Load; columnsLoad: Load; computeLoad: Load
  result: JointDisplayComputeResponse | undefined
  onPlace: (target: PlacementTarget, strandKey: string, item: ListedItem) => void
}) {
  const unplaced = listings.flatMap(l => l.items.filter(it => it.rows.length === 0).map(it => ({ l, it })))
  const strands = displayStrands(display)
  const results = new Map((result?.rows ?? []).map(r => [r.key, r]))
  return (
    <div className="space-y-4">
      {codesLoad.status !== 'ready' && (
        <LoadState load={codesLoad} loadingLabel="Listing the codes with material…" failedTitle="The codes could not be listed" size="panel" />
      )}
      {columnsLoad.status !== 'ready' && (
        <LoadState load={columnsLoad} loadingLabel="Listing the variables…" failedTitle="The variables could not be listed" size="panel" />
      )}
      {codesLoad.status === 'ready' && columnsLoad.status === 'ready' && unplaced.length === 0 && (
        <p className="text-xs text-mm-text-muted">{GUIDED_ALL_PLACED_TEXT}</p>
      )}
      {unplaced.length > 0 && (
        <ul className="space-y-1.5">
          {unplaced.map(({ l, it }, index) => (
            <PlacementRow key={`${l.strandKey}-${it.kind}-${it.id}`} display={display} listing={l} item={it}
              index={index} onPlace={onPlace} />
          ))}
        </ul>
      )}
      {/* PIP: "not identified" so the researcher can see the gaps — here DERIVED, never typed; a
          strand not measured says why (#1659). */}
      {computeLoad.status !== 'ready' ? (
        <LoadState load={computeLoad} loadingLabel="Computing the joint display…" failedTitle="The joint display could not be computed" size="panel" />
      ) : (
      <ScrollableTable>
        <table className="w-full border-collapse text-[12.5px]">
          <caption className="sr-only">Each construct, and what it holds from each strand</caption>
          <thead>
            <tr className="border-b border-mm-border-medium text-left text-mm-text-secondary">
              <th scope="col" className="px-2 py-1 font-semibold">Construct</th>
              {strands.map(s => <th key={s.key} scope="col" className="px-2 py-1 font-semibold">{strandTag(display, s)}</th>)}
            </tr>
          </thead>
          <tbody>
            {display.rows.map((r, i) => {
              const rs = results.get(r.key)
              const measured = rs ? rowStrands(display, rs) : null
              return (
                <tr key={r.key} className="border-b border-mm-border-subtle align-top">
                  <th scope="row" className="px-2 py-1 text-left font-medium text-mm-text">{constructName(r, i)}</th>
                  {strands.map(s => {
                    const m = measured?.find(x => x.strand.key === s.key)
                    return (
                      <td key={s.key} className={`px-2 py-1 ${m?.notMeasured ? 'italic text-mm-orange-text' : 'text-mm-text'}`}>
                        {m?.notMeasured ? notMeasuredText(m.notMeasuredReason, s.kind) : boundNames(rs, s.key).join(', ')}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </ScrollableTable>
      )}
    </div>
  )
}

/**
 * One unplaced item: a select that CHOOSES a construct and a *Place* button that writes. The select
 * never writes — arrow keys change a closed native select on Windows, which placed an item the
 * researcher was only browsing past, then moved focus to the next one (WCAG 3.2.2; the 2026-11-24e
 * review). Every construct is offered equally, in display order — the app ranks none (D169.1); one
 * at the cap for this strand (D317), or a new one past the display's row cap, is offered disabled,
 * saying why.
 */
function PlacementRow({ display, listing, item, index, onPlace }: {
  display: JointDisplay; listing: StrandListing; item: ListedItem; index: number
  onPlace: (target: PlacementTarget, strandKey: string, item: ListedItem) => void
}) {
  const [target, setTarget] = useState('')
  const rowsFull = constructsFull(display)
  return (
    <li className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 text-mm-text">{item.name} <span className="text-xs text-mm-text-muted">· {listing.tag}</span></span>
      <select aria-label={guidedTargetLabel(item.name, listing.tag)} value={target} data-guided-place=""
        className="h-8 rounded-md border border-mm-border-medium bg-mm-surface px-2 text-xs text-mm-text"
        onChange={e => setTarget(e.target.value)}>
        <option value="">{GUIDED_PLACE_PROMPT}</option>
        {display.rows.map((r, i) => {
          const full = bindingFull(r, listing.strandKey, item.kind)
          return (
            <option key={r.key} value={r.key} disabled={full}>
              {full ? guidedPlaceFullOption(constructName(r, i)) : constructName(r, i)}
            </option>
          )
        })}
        <option value="__new__" disabled={rowsFull}>{rowsFull ? GUIDED_NEW_ROW_FULL_OPTION : GUIDED_NEW_ROW_OPTION}</option>
      </select>
      {/* Offered once a construct is chosen. A placement takes this row away (#1660, D345): focus
          lands on the next item's select, else the Matching tab once every item is placed. */}
      <Button type="button" size="sm" variant="outline" disabled={!target} aria-label={guidedPlaceLabel(item.name, listing.tag)}
        onClick={e => {
          if (!target) return
          const land = landAfterPress(e.currentTarget, scope =>
            atOrBefore(scope, 'select[data-guided-place]', index)
              ?? scope.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))
          onPlace(target === '__new__' ? { newRow: true } : { rowKey: target }, listing.strandKey, item)
          land()
        }}>
        {GUIDED_PLACE_BUTTON}
      </Button>
    </li>
  )
}

/** The names a row binds from a strand, from the compute's answer (the live names, D168). */
function boundNames(result: JointDisplayRowResult | undefined, strandKey: string): string[] {
  const st = result ? resultStrands(result)[strandKey] : undefined
  return st ? [...st.codes.map(c => c.name), ...st.variables.map(v => v.name), ...st.observation_codes.map(o => o.name)] : []
}

function CheckingStep({ display, computeLoad, result, viewer, codesLoad, columnsLoad, unplaced }: {
  display: JointDisplay; computeLoad: Load; result: JointDisplayComputeResponse | undefined
  viewer: ReturnType<typeof baselineScopeOf>; codesLoad: Load; columnsLoad: Load
  unplaced: { codes: number; variables: number } | null
}) {
  const checks = computeLoad.status === 'ready' ? displayChecks(display, result ?? null, viewer) : []
  // "Nothing open" rests on the checks AND the listing's count: it is said only once both
  // answered and neither has anything (`list-load-state.md` §1, a claim over several lists).
  const nothingOpen = checks.length === 0 && unplaced != null && unplaced.codes + unplaced.variables === 0
  return (
    <div className="space-y-3">
      <h3 className="text-xs font-semibold text-mm-text">What the app can check</h3>
      {unplaced && <p className="text-mm-text">{guidedUnplacedText(unplaced.codes, unplaced.variables)}</p>}
      {codesLoad.status !== 'ready' && (
        <LoadState load={codesLoad} loadingLabel="Listing the codes with material…" failedTitle="The codes could not be listed" size="panel" />
      )}
      {columnsLoad.status !== 'ready' && (
        <LoadState load={columnsLoad} loadingLabel="Listing the variables…" failedTitle="The variables could not be listed" size="panel" />
      )}
      {computeLoad.status !== 'ready' ? (
        <LoadState load={computeLoad} loadingLabel="Computing the joint display…" failedTitle="The joint display could not be computed" size="panel" />
      ) : nothingOpen ? <p className="text-mm-text-muted">{GUIDED_NO_CHECKS_TEXT}</p> : checks.length === 0 ? null : (
        <ul className="list-disc pl-5 space-y-0.5" data-testid="guided-checks">
          {checks.map(c => <li key={`${c.kind}-${c.rowKey}-${c.text}`}>{c.text}</li>)}
        </ul>
      )}
      <h3 className="text-xs font-semibold text-mm-text">What a person checks</h3>
      <p className="text-mm-text-secondary">{GUIDED_DEBRIEF_TEXT}</p>
    </div>
  )
}

function PillarStep({ display, computeLoad, result, displayKey, scope, self, withholding, coderName, onChangeRow }: {
  display: JointDisplay; computeLoad: Load; result: JointDisplayComputeResponse | undefined
  displayKey: string; scope: DisplayCoderScope | null; self: number | null; withholding: boolean
  coderName: (id: number) => string | null
  onChangeRow: (rowKey: string, patch: Partial<JointDisplayRow>) => void
}) {
  const results = new Map((result?.rows ?? []).map(r => [r.key, r]))
  // The editors wait for the numbers, as the open construct does: a meta-inference saved before
  // they answer carries no stamp (D168.5 — its drift could never fire), and a pair offered a fit
  // before them may turn out not applicable (2026-11-24e review, blocking).
  if (computeLoad.status !== 'ready') {
    return <LoadState load={computeLoad} loadingLabel="Computing the joint display…" failedTitle="The joint display could not be computed" size="panel" />
  }
  return (
    <div className="space-y-5">
      {display.rows.map((row, i) => (
        <PillarRow key={row.key} display={display} row={row} index={i} result={results.get(row.key) ?? null}
          draftKey={`jd-draft:${displayKey}:${row.key}`} scope={scope} self={self} withholding={withholding} coderName={coderName}
          onChange={patch => onChangeRow(row.key, patch)} />
      ))}
    </div>
  )
}

function PillarRow({ display, row, index, result, draftKey, scope, self, withholding, coderName, onChange }: {
  display: JointDisplay; row: JointDisplayRow; index: number; result: JointDisplayRowResult | null
  draftKey: string; scope: DisplayCoderScope | null; self: number | null; withholding: boolean
  coderName: (id: number) => string | null
  onChange: (patch: Partial<JointDisplayRow>) => void
}) {
  const id = useId()
  const construct = constructName(row, index)
  return (
    <section aria-labelledby={id} className="space-y-2 rounded-md border border-mm-border-subtle bg-mm-surface p-3">
      <h3 id={id} className="text-sm font-semibold text-mm-text">{construct}</h3>
      {/* The open construct's own editors: one fit per named pair, then the meta-inference. */}
      <PairFits construct={construct} display={display} row={row} result={result} isEditable fieldId={id} onChange={onChange} />
      <MetaInferenceEditor construct={construct} display={display} row={row} result={result} isEditable self={self} withholding={withholding}
        authorName={coderName} draftKey={draftKey} scope={scope} onChange={onChange} />
    </section>
  )
}
