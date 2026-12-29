import { useState, useRef, useCallback, useMemo } from 'react'
import { Link, useNavigate } from 'react-router'
import { FOCUS_RING } from '@/lib/selection'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { FileInput, ChevronRight, SlidersHorizontal, Pencil, Trash2, Palette, Package, MessageSquareText, Table2, Users, Loader2, TableProperties as TablePropertiesIcon } from 'lucide-react'
import { datasetsApi, domainsApi, textCodingApi, extractApiError, retryUnanswered} from '@/lib/api'
import { useListLoad } from '@/hooks/useListLoad'
import { useMainContentLanding } from '@/hooks/useMainContentLanding'
import { LoadState } from '@/components/LoadStatus'
import { toast } from 'sonner'
import { setPendingImportFiles } from '@/lib/pending-import-files'
import { forgetCachedProjectPages } from '@/lib/project-cache'
import { DATASET_FORMAT_LABEL, isSupportedDatasetFile } from '@/lib/dataset-import-formats'
import { sortSources, type SortDirection, type SourceSortKey } from '@/lib/source-list-sort'
import SourceListToolbar from '@/components/SourceListToolbar'
import { DATE_AND_NAME_SORTS, SOURCE_TAB_CLASS } from '@/lib/source-list-toolbar'
import { useProjectLayout } from '@/layouts/ProjectLayout'
import { DeleteDatasetDialog } from '@/components/DeleteDatasetDialog'
import InlineEditableText from '@/components/InlineEditableText'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ColorSwatchPicker } from '@/components/ColorSwatchPicker'
import { getDatasetAccent } from '@/components/crosswalk/dataset-color'
import { variableViewPath } from '@/lib/dataset-routes'
import { isManagedDataset, managedDatasetRefusal } from '@/lib/managed-dataset'
import { MODE_DISABLED_CLASS, modeDisabledProps } from '@/lib/mode-disabled'

export default function DatasetsListPage() {
  const { projectId, openCodebook } = useProjectLayout()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const datasetsQuery = useQuery({
    queryKey: ['datasets', projectId],
    queryFn: () => datasetsApi.list(projectId),
    enabled: !isNaN(projectId),
    retry: retryUnanswered,
  })
  const datasetsData = datasetsQuery.data
  const datasetsLoad = useListLoad(datasetsQuery)
  const mainLanding = useMainContentLanding()

  const { data: domainsData } = useQuery({
    queryKey: ['analysis-domains', projectId],
    queryFn: () => domainsApi.list(projectId),
    enabled: !isNaN(projectId),
  })

  const { data: textColumnsData } = useQuery({
    queryKey: ['text-columns', projectId],
    queryFn: () => textCodingApi.columns(projectId),
    enabled: !isNaN(projectId),
  })

  const datasets = useMemo(() => datasetsData?.datasets ?? [], [datasetsData?.datasets])
  const allDatasetIds = useMemo(() => datasets.map(d => d.id), [datasets])
  const domainCount = domainsData?.domains?.length ?? 0

  // #1008 — search and sort, which this list never had. Name and date only: a
  // dataset has no single coding-progress figure, so offering "Most coded" here
  // would be a control with nothing real to sort on.
  const [sortBy, setSortBy] = useState<SourceSortKey>('date')
  const [sortDir, setSortDir] = useState<SortDirection>('desc')
  const [searchText, setSearchText] = useState('')
  const filteredAndSorted = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    const shown = q ? datasets.filter(d => d.name.toLowerCase().includes(q)) : datasets
    return sortSources(shown, sortBy, sortDir, d => d.created_at)
  }, [datasets, searchText, sortBy, sortDir])
  const hasTextColumns = (textColumnsData?.columns?.length ?? 0) > 0

  // Row 45 (i) — the project's participant table, if it has one. `managed_kind`
  // is the ONE property that names it; never match on the dataset's NAME, which
  // the researcher may rename freely (renaming does not touch the row set, so it
  // is on the allowed side of "locked spine, open columns").
  const participantTable = datasets.find(d => isManagedDataset(d)) ?? null

  /**
   * Row 47 — author a dataset by hand.
   *
   * ⚠️ It lands on the new table's Data view, whose empty state names the two
   * next steps. Creating a table and leaving the researcher on the list is the
   * shape `useCreateVariable` records: the thing you just made, invisible.
   */
  const [blankName, setBlankName] = useState('')
  const [blankOpen, setBlankOpen] = useState(false)
  const blankTableMutation = useMutation({
    mutationFn: (name: string) => datasetsApi.create(projectId, { name }),
    onSuccess: (ds) => {
      queryClient.invalidateQueries({ queryKey: ['datasets', projectId] })
      // #1764 OT-3 review: the project's `dataset_count` — the rail's count, and since
      // OT-3 what the Export dialog's two dataset boxes read — stayed 0 for its 60 s cache.
      queryClient.invalidateQueries({ queryKey: ['project', projectId] })
      setBlankOpen(false)
      setBlankName('')
      toast.success(`"${ds.name}" created`)
      navigate(`/projects/${projectId}/datasets/${ds.id}`)
    },
    onError: (err: Error) => toast.error(
      extractApiError(err, 'Could not create the table'),
    ),
  })

  const participantTableMutation = useMutation({
    mutationFn: () => datasetsApi.createParticipantsDataset(projectId),
    onSuccess: (ds) => {
      queryClient.invalidateQueries({ queryKey: ['datasets', projectId] })
      queryClient.invalidateQueries({ queryKey: ['project-summary', projectId] })
      queryClient.invalidateQueries({ queryKey: ['project', projectId] })  // #1764 OT-3 review
      navigate(`/projects/${projectId}/datasets/${ds.id}`)
    },
    onError: (err: Error) => toast.error(
      // The server's own sentence, never a generic one — a refusal the client
      // paraphrases is the #842/#871 class.
      extractApiError(err, 'Could not create the participant table'),
    ),
  })

  const deleteMutation = useMutation({
    mutationFn: (datasetId: number) => datasetsApi.delete(projectId, datasetId),
    onSuccess: () => {
      setDeleteDataset(null)
    },
    // #1226: the next dataset created takes this id, and this one's grid
    // (`['dataset', pid, did]`, `['dataset-data', pid, did, offset]`) is still
    // cached. On SETTLED: a large dataset's delete can outlast the client's wait
    // and still finish. `['project', …]` carries the TopRail count, which stayed
    // at the old number.
    onSettled: () => {
      forgetCachedProjectPages(queryClient)
      queryClient.invalidateQueries({ queryKey: ['datasets', projectId] })
      queryClient.invalidateQueries({ queryKey: ['project-summary', projectId] })
      queryClient.invalidateQueries({ queryKey: ['project', projectId] })
    },
    onError: (err: Error) => toast.error(extractApiError(err, 'Failed to delete dataset')),
  })

  const [deleteDataset, setDeleteDataset] = useState<{ id: number; name: string } | null>(null)
  const [editingDatasetId, setEditingDatasetId] = useState<number | null>(null)
  const [colorPickerDatasetId, setColorPickerDatasetId] = useState<number | null>(null)

  const updateDatasetMutation = useMutation({
    mutationFn: ({ id, ...data }: { id: number; name?: string; color?: string | null }) =>
      datasetsApi.update(projectId, id, data),
    onSuccess: (_result, variables) => {
      // #2199: a title is on many pages, and can be a name. A color is not.
      if (variables.name !== undefined) forgetCachedProjectPages(queryClient)
      queryClient.invalidateQueries({ queryKey: ['datasets', projectId] })
      queryClient.invalidateQueries({ queryKey: ['dataset', projectId, variables.id] })
      // The crosswalk's all-columns query carries the denormalized
      // dataset_color — invalidate so the dot picks up the new color
      // without a hard refresh.
      queryClient.invalidateQueries({ queryKey: ['project-columns', projectId] })
      queryClient.invalidateQueries({ queryKey: ['project-summary', projectId] })
    },
    onError: (err: Error) => toast.error(extractApiError(err, 'Failed to update dataset')),
  })

  // Drag-and-drop
  const [isDragOver, setIsDragOver] = useState(false)
  const dragCounterRef = useRef(0)

  const dragHandlers = useCallback(() => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragEnter: (e: React.DragEvent) => {
      e.preventDefault()
      dragCounterRef.current++
      setIsDragOver(true)
    },
    onDragLeave: (e: React.DragEvent) => {
      e.preventDefault()
      dragCounterRef.current--
      if (dragCounterRef.current <= 0) {
        dragCounterRef.current = 0
        setIsDragOver(false)
      }
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      dragCounterRef.current = 0
      setIsDragOver(false)
      const droppedFiles = Array.from(e.dataTransfer.files)
      // #540: route through the single-source format gate — this filter was the
      // one consumer the dataset-import-formats sweep missed, silently dropping
      // .xlsx/.sav files that every other surface accepts.
      const supportedFiles = droppedFiles.filter(f => isSupportedDatasetFile(f.name))
      if (supportedFiles.length === 0) {
        // #1008: say why, rather than letting the drop vanish.
        toast.error(`Drop a dataset (${DATASET_FORMAT_LABEL}) here.`)
        return
      }
      setPendingImportFiles(supportedFiles, 'dataset')
      navigate(`/projects/${projectId}/datasets/import`)
    },
  }), [projectId, navigate])

  /**
   * #963 — ONE gate for both non-ready states.
   *
   * The hand-written line this replaces covered only `isLoading`, and React
   * Query v5 reports that `false` once a failure has SETTLED — so a failed load
   * fell straight through to "No datasets yet" with the import affordance
   * beside it. Driven on the running app: the page said that while the nav rail
   * next to it still showed the real count from another query.
   *
   * `LoadState` is also what gives this wait a `role="status"`, the shared
   * slow-load hint and, on a failure, a Retry (`components/LoadStatus.tsx`).
   */
  if (datasetsLoad.status !== 'ready') {
    return (
      <div className="max-w-5xl mx-auto px-3.5 py-3.5">
        <LoadState
          load={datasetsLoad}
          loadingLabel="Loading datasets…"
          failedTitle="Your datasets could not be loaded."
          landingRef={mainLanding}
        />
      </div>
    )
  }

  return (
    // #1902 (c) — DECIDED 2026-12-11d to differ from the sibling list pages
    // (`max-w-4xl`, one toolbar row), on pictures: this list is a six-column
    // TABLE where theirs are card grids, and it carries two more tabs (Variable
    // Groups, Code Text) and two more tools. MEASURED at 1350 px: the tabs are
    // 532 px and search + sort 334 px more, so no arrangement fits one row at
    // either width — folding the two table buttons into a menu still took two
    // rows, and *Add participant table* stays visible on purpose (row 45, above).
    // Not drift: do not "align" it.
    <div className="max-w-5xl mx-auto px-3.5 py-3.5">
      <SourceListToolbar
        title="All Datasets"
        count={datasets.length}
        accent="orange"
        noun="datasets"
        onOpenCodebook={openCodebook}
        extraTabs={<>
          <button
            onClick={() => navigate(`/projects/${projectId}/datasets/variable-groups`)}
            type="button"
            className={SOURCE_TAB_CLASS}
          >
            <Package className="w-3.5 h-3.5" aria-hidden="true" />
            Variable Groups{domainCount > 0 ? ` (${domainCount})` : ''}
            <ChevronRight className="w-3 h-3" />
          </button>
          {hasTextColumns && (
            <button
              onClick={() => navigate(`/projects/${projectId}/datasets/text-coding`)}
              type="button"
              className={SOURCE_TAB_CLASS}
            >
              <MessageSquareText className="w-3.5 h-3.5" aria-hidden="true" />
              Code Text
              <ChevronRight className="w-3 h-3" />
            </button>
          )}
        </>}
        showListControls={datasets.length > 0}
        searchText={searchText}
        onSearchChange={setSearchText}
        sortChoices={DATE_AND_NAME_SORTS}
        sortBy={sortBy}
        sortDir={sortDir}
        onSortChange={(key, dir) => { setSortBy(key); setSortDir(dir) }}
        actions={<>
          {/* Row 45 (i) step 4 — THE CREATION AFFORDANCE. Until this existed
              nothing in the product could make a participant table at all, so
              the whole seam was unreachable.

              🔴 It renders whether or not the table exists, and says which:
              a capability not listed where its siblings are is, for discovery,
              ABSENT (`feedback_entry_points_are_a_population`). When the table
              exists this is a "take me there" link, which is also why the
              endpoint is idempotent rather than 409ing a second call. */}
          {/* #907: the explanation is a DESCRIPTION (`title`), never an
              `aria-label` — that replaced the visible words entirely, so the
              control announced "Create a table with one record per
              participant…" while the screen said "Add participant table"
              (WCAG 2.5.3, Label in Name: the name must CONTAIN the visible
              label). Measured in Chrome's tree in both states. */}
          <button
            onClick={() => participantTableMutation.mutate()}
            disabled={participantTableMutation.isPending}
            title={
              participantTable
                ? `Open ${participantTable.name}, the table of per-participant variables`
                : 'Create a table with one record per participant, to hold per-person variables'
            }
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-sm font-medium text-mm-text-muted hover:text-mm-text transition-colors border border-mm-surface-border hover:border-mm-text-muted disabled:opacity-50"
          >
            {participantTableMutation.isPending
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              : <Users className="w-3.5 h-3.5" aria-hidden="true" />}
            {/* #1073 (b): the call has no client timeout now, and on a large
                project it runs ~30 s — so the button SAYS it is working rather
                than sitting dimmed. Both sentences describe what the server is
                doing: creating calls refresh, so an existing table is updated. */}
            {participantTableMutation.isPending
              ? (participantTable ? 'Updating participant table…' : 'Building participant table…')
              : (participantTable ? 'Participant table' : 'Add participant table')}
          </button>
          {/* The button is disabled while it runs, so its new words are not
              announced; this says it once, and why it may take a while. */}
          <span role="status" className="sr-only">
            {participantTableMutation.isPending
              ? 'Building the participant table. On a large project this can take a minute.'
              : ''}
          </span>
          {/* Row 47. Labelled "Blank table" and not "New table": the two
              controls beside it also produce tables, so the distinguishing fact
              is that this one starts EMPTY. */}
          <button
            onClick={() => setBlankOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md text-sm font-medium text-mm-text-muted hover:text-mm-text transition-colors border border-mm-surface-border hover:border-mm-text-muted"
          >
            <TablePropertiesIcon className="w-3.5 h-3.5" aria-hidden="true" />
            Blank table
          </button>
        </>}
        onImport={() => navigate(`/projects/${projectId}/datasets/import`)}
      />

      {/* Content */}
      {datasets.length === 0 ? (
        /* Empty state with drag-and-drop */
        <div
          className={`rounded-lg border bg-mm-surface p-12 text-center transition-colors ${
            isDragOver
              ? 'border-[hsl(var(--mm-orange))] border-2'
              : 'border-mm-surface-border'
          }`}
          {...dragHandlers()}
        >
          <Table2 className="w-8 h-8 mx-auto mb-4 text-mm-text-faint" aria-hidden="true" />
          {isDragOver ? (
            <>
              <h2 className="text-lg font-semibold text-[hsl(var(--mm-orange))] mb-2">Drop dataset files to import</h2>
              <p className="text-sm text-mm-text-muted">Release to start importing datasets</p>
            </>
          ) : (
            <>
              <h2 className="text-lg font-semibold text-mm-text mb-2">No datasets yet</h2>
              <p className="text-sm text-mm-text-muted mb-6">
                {/* #1902 (c): the comma splice mended, in the siblings' form. */}
                Import a dataset to add quantitative data, or drag and drop files here — {DATASET_FORMAT_LABEL}. You can also start a blank table and type it in.
              </p>
              {/* Row 47 — TWO ways to start now. A capability not listed where
                  its sibling is is, for discovery, absent. */}
              <div className="flex items-center justify-center gap-2">
                <button
                  onClick={() => navigate(`/projects/${projectId}/datasets/import`)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium text-mm-on-fill bg-mm-orange-fill hover:opacity-90 transition-opacity"
                >
                  <FileInput className="w-4 h-4" />
                  Import Dataset
                </button>
                <button
                  onClick={() => setBlankOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium text-mm-text-muted hover:text-mm-text transition-colors border border-mm-surface-border hover:border-mm-text-muted"
                >
                  <TablePropertiesIcon className="w-4 h-4" aria-hidden="true" />
                  Start a blank table
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        /* Dataset table */
        <div className="rounded-lg border border-mm-surface-border bg-mm-surface shadow-mm-card overflow-hidden">
          <table className="w-full">
            <caption className="sr-only">Datasets in this project, with record, variable and open-ended counts.</caption>
            <thead>
              <tr className="border-b border-mm-surface-border">
                <th className="px-4 py-3 text-left text-[13px] font-medium text-mm-text-muted">Name</th>
                <th className="px-4 py-3 text-left text-[13px] font-medium text-mm-text-muted">Source</th>
                <th className="px-4 py-3 text-right text-[13px] font-medium text-mm-text-muted">Records</th>
                <th className="px-4 py-3 text-right text-[13px] font-medium text-mm-text-muted">Variables</th>
                <th className="px-4 py-3 text-right text-[13px] font-medium text-mm-text-muted">Open-Ended</th>
                {/* Row 47: this column is `created_at`, and "Imported" stopped being
                    true for the participant table and is now false for a
                    hand-authored one too. */}
                <th className="px-4 py-3 text-right text-[13px] font-medium text-mm-text-muted">Created</th>
                <th className="px-4 py-3 w-16"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-mm-border-subtle">
              {filteredAndSorted.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-mm-text-muted text-sm">
                    No datasets matching &lsquo;{searchText}&rsquo;
                  </td>
                </tr>
              )}
              {filteredAndSorted.map((ds) => {
                // 🔴 #1008: the accent is derived from the dataset's position in
                // the FULL, server-ordered list — never the sorted or filtered
                // one, or a dataset's colour would change as the researcher sorts
                // and stop matching the same dataset in the crosswalk.
                const accentColor = getDatasetAccent(ds.id, allDatasetIds, ds.color)
                return (
                <ContextMenu key={ds.id}>
                  <ContextMenuTrigger asChild>
                    <tr
                      className="hover:bg-mm-bg cursor-pointer transition-colors"
                      onClick={() => navigate(`/projects/${projectId}/datasets/${ds.id}`)}
                    >
                      <td className="px-4 py-3 text-sm font-medium text-mm-text">
                        <div className="flex items-center gap-2">
                          <Popover
                            open={colorPickerDatasetId === ds.id}
                            onOpenChange={(open) => setColorPickerDatasetId(open ? ds.id : null)}
                          >
                            <PopoverTrigger asChild>
                              <button
                                type="button"
                                aria-label={`Change color for ${ds.name}`}
                                title={ds.color
                                  ? `${ds.name}: ${ds.color} — click to change`
                                  : `${ds.name}: auto-assigned color — click to customize`}
                                className="flex-none w-3 h-3 rounded-full border border-mm-border-subtle hover:scale-110 transition-transform focus-visible:ring-2 focus-visible:ring-ring focus:outline-none"
                                style={{ backgroundColor: accentColor }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                }}
                              />
                            </PopoverTrigger>
                            <PopoverContent
                              aria-label="Dataset color"
                              align="start"
                              className="w-auto p-3"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="text-xs text-mm-text-muted mb-2">
                                Color for <span className="font-medium text-mm-text">{ds.name}</span>
                              </div>
                              <ColorSwatchPicker
                                value={ds.color || accentColor}
                                onChange={(color) => {
                                  updateDatasetMutation.mutate({ id: ds.id, color })
                                  setColorPickerDatasetId(null)
                                }}
                              />
                              {ds.color && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="mt-2 w-full text-xs"
                                  onClick={() => {
                                    updateDatasetMutation.mutate({ id: ds.id, color: null })
                                    setColorPickerDatasetId(null)
                                  }}
                                >
                                  Reset to auto color
                                </Button>
                              )}
                            </PopoverContent>
                          </Popover>
                          {/* #2074 — a real link: a click on the name opens the dataset, and so does the
                              keyboard, which had no way to a row. It keeps its own click, or the row's
                              would open the page a second time. */}
                          {editingDatasetId === ds.id ? (
                            <InlineEditableText
                              editOn="request"
                              value={ds.name}
                              onSave={(name) => updateDatasetMutation.mutate({ id: ds.id, name })}
                              className="text-sm font-medium text-mm-text"
                              inputClassName="text-sm font-medium"
                              startEditing
                              onEditEnd={() => setEditingDatasetId(null)}
                            />
                          ) : (
                            <Link
                              to={`/projects/${projectId}/datasets/${ds.id}`}
                              onClick={e => e.stopPropagation()}
                              className={`rounded-sm text-sm font-medium text-mm-text hover:underline underline-offset-2 ${FOCUS_RING}`}
                            >
                              {ds.name}
                            </Link>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm text-mm-text-muted">{ds.source || '\u2014'}</td>
                      <td className="px-4 py-3 text-sm text-right font-mono tabular-nums text-mm-text">{ds.row_count}</td>
                      <td className="px-4 py-3 text-sm text-right font-mono tabular-nums text-mm-orange-text">{ds.column_count}</td>
                      <td className="px-4 py-3 text-sm text-right font-mono tabular-nums text-mm-purple-text">
                        {ds.open_ended_count > 0 ? ds.open_ended_count : '\u2014'}
                      </td>
                      <td className="px-4 py-3 text-sm text-right text-mm-text-muted">
                        {new Date(ds.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            className="px-2 py-0.5 rounded text-[11px] font-medium bg-[hsl(var(--mm-orange)/0.08)] border border-[hsl(var(--mm-orange)/0.18)] text-mm-orange-text hover:opacity-80 transition-opacity"
                            aria-label={`Open the Variables view for ${ds.name}`}
                            onClick={e => {
                              e.stopPropagation()
                              navigate(variableViewPath(projectId, ds.id))
                            }}
                          >
                            Variables
                          </button>
                          <ChevronRight className="w-4 h-4 text-mm-text-faint" />
                        </div>
                      </td>
                    </tr>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => setEditingDatasetId(ds.id)}>
                      <Pencil className="w-4 h-4 mr-2" />
                      Rename
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => setColorPickerDatasetId(ds.id)}>
                      <Palette className="w-4 h-4 mr-2" />
                      Change color…
                    </ContextMenuItem>
                    <ContextMenuItem
                      onClick={() => navigate(variableViewPath(projectId, ds.id))}
                    >
                      <SlidersHorizontal className="w-4 h-4 mr-2" />
                      Variables
                    </ContextMenuItem>
                    {/* Row 45 (i) — a tool-maintained table REFUSES this
                        server-side (409), so an ungated item would open a
                        confirm promising permanent deletion that the server then
                        declines: #812's defect exactly, one seam over. It takes
                        the PERSISTENT-MODE arm rather than vanishing — the
                        researcher needs to learn the table is kept in step with
                        their participants and where to remove one. The click
                        guard inside `modeDisabledProps` is the load-bearing
                        half; `aria-disabled` changes what a control announces
                        and nothing about what it does. */}
                    <ContextMenuItem
                      {...modeDisabledProps<HTMLDivElement>({
                        label: `Delete ${ds.name}`,
                        blockedReason: managedDatasetRefusal(ds, 'deleteDataset'),
                        onActivate: () => setDeleteDataset({ id: ds.id, name: ds.name }),
                      })}
                      title={managedDatasetRefusal(ds, 'deleteDataset') ?? undefined}
                      className={`text-red-600 ${MODE_DISABLED_CLASS}`}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      Delete Dataset
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Delete confirmation */}
      {/* Row 47 — the blank-table dialog. Name only: an empty table guesses
          nothing about its columns (see `DatasetCreate`), and asking for them
          here would be asking before the researcher has the data in front of
          them. */}
      <Dialog open={blankOpen} onOpenChange={(o) => { if (!o) { setBlankOpen(false); setBlankName('') } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New blank table</DialogTitle>
            <DialogDescription>
              A table you fill in by hand — for the small reference tables that
              exist nowhere as a file, like sites, cohorts or departments.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const name = blankName.trim()
              if (!name) return
              blankTableMutation.mutate(name)
            }}
          >
            <label htmlFor="blank-table-name" className="block text-sm font-medium text-mm-text mb-1.5">
              Table name
            </label>
            <input
              id="blank-table-name"
              autoFocus
              value={blankName}
              onChange={(e) => setBlankName(e.target.value)}
              maxLength={255}
              placeholder="Departments"
              className="w-full px-3 py-2 text-sm border border-mm-surface-border rounded-md bg-mm-bg focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <DialogFooter className="mt-4">
              <Button
                type="button"
                variant="ghost"
                onClick={() => { setBlankOpen(false); setBlankName('') }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={blankName.trim() === '' || blankTableMutation.isPending}
              >
                {blankTableMutation.isPending ? 'Creating…' : 'Create table'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DeleteDatasetDialog
        projectId={projectId}
        dataset={deleteDataset}
        isPending={deleteMutation.isPending}
        onCancel={() => setDeleteDataset(null)}
        onConfirm={(datasetId) => deleteMutation.mutate(datasetId)}
      />
    </div>
  )
}
