import { lazy } from 'react'
import { Routes, Route, Navigate, useParams, useLocation } from 'react-router'
import { AuthProvider, useAuth } from '@/lib/auth-context'
import { ThemeProvider } from '@/lib/theme-context'
import { ThemedToaster } from '@/components/ThemedToaster'
import { ZoomProvider } from '@/lib/zoom-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { variableViewPath } from '@/lib/dataset-routes'
import LegacyRedirect from '@/components/LegacyRedirect'
import Dashboard from '@/pages/Dashboard'
import ProjectLayout from '@/layouts/ProjectLayout'
import OverviewPage from '@/pages/OverviewPage'
import ConversationsListPage from '@/pages/ConversationsListPage'
import DatasetsListPage from '@/pages/DatasetsListPage'
import DocumentsListPage from '@/pages/DocumentsListPage'
import ObservationsListPage from '@/pages/ObservationsListPage'
import AnalysisHubPage from '@/pages/AnalysisHubPage'
import ParticipantsPage from '@/pages/ParticipantsPage'
import MemosNotesPage from '@/pages/MemosNotesPage'
import SettingsPage from '@/pages/SettingsPage'

// Lazy-loaded pages — heavy workbenches and import flows split into separate chunks
const ConversationImport = lazy(() => import('./pages/ConversationImport'))
const CodingWorkbench = lazy(() => import('./pages/CodingWorkbench'))
const DatasetImport = lazy(() => import('./pages/DatasetImport'))
const DatasetView = lazy(() => import('./pages/DatasetView'))
const RecodeWorkbench = lazy(() => import('./pages/RecodeWorkbench'))
const AppendImport = lazy(() => import('./pages/AppendImport'))
const CrosswalkView = lazy(() => import('./pages/CrosswalkView'))
const TextCodingView = lazy(() => import('./pages/TextCodingView'))
const DocumentImport = lazy(() => import('./pages/DocumentImport'))
const ObservationImport = lazy(() => import('./pages/ObservationImport'))
const ObservationWorkbench = lazy(() => import('./pages/ObservationWorkbench'))
const DocumentCodingWorkbench = lazy(() => import('./pages/DocumentCodingWorkbench'))
const AnalysisView = lazy(() => import('./pages/AnalysisView'))
const QualitativeAnalysisView = lazy(() => import('./pages/QualitativeAnalysisView'))
const CanvasView = lazy(() => import('./pages/CanvasView'))
const CanvasCompareView = lazy(() => import('./pages/CanvasCompareView'))
const CodebookView = lazy(() => import('./pages/CodebookView'))
const RatingSweep = lazy(() => import('./pages/RatingSweep'))
const CodingImport = lazy(() => import('./pages/CodingImport'))
const MergeProject = lazy(() => import('./pages/MergeProject'))
const AuditTrailPage = lazy(() => import('./pages/AuditTrailPage'))

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  // Local-first: there is no login. AuthProvider auto-authenticates via /status
  // (a coder is auto-provisioned), so we only gate on the initial load.
  const { isLoading } = useAuth()

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-muted-foreground">Loading...</div>
      </div>
    )
  }

  return <>{children}</>
}

/**
 * `…/datasets/:id/recode` → `…/datasets/:id/variables`, query string intact.
 *
 * Its own component rather than a `LegacyRedirect` call because the target
 * needs `:datasetId` as well as `:projectId`, and the path comes from
 * `lib/dataset-routes.ts` so the redirect cannot drift from what the five
 * in-app call sites link to.
 */
function LegacyRecodeRedirect() {
  const { projectId, datasetId } = useParams()
  const { search } = useLocation()
  return <Navigate to={`${variableViewPath(projectId!, datasetId!)}${search}`} replace />
}

function AppRoutes() {
  return (
    <Routes>
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Dashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/settings"
        element={
          <ProtectedRoute>
            <SettingsPage />
          </ProtectedRoute>
        }
      />

      {/* Project layout with nested routes */}
      <Route
        path="/projects/:projectId"
        element={
          <ProtectedRoute>
            <ProjectLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<OverviewPage />} />
        <Route path="merge" element={<MergeProject />} />{/* Track J · J3-2 */}
        <Route path="conversations" element={<ConversationsListPage />} />
        <Route path="conversations/import" element={<ConversationImport />} />
        <Route path="conversations/:conversationId" element={<CodingWorkbench />} />
        <Route path="datasets" element={<DatasetsListPage />} />
        <Route path="datasets/import" element={<DatasetImport />} />
        <Route path="datasets/variable-groups" element={<CrosswalkView />} />
        <Route path="datasets/text-coding" element={<TextCodingView />} />
        <Route path="datasets/:datasetId" element={<DatasetView />} />
        <Route path="datasets/:datasetId/variables" element={<RecodeWorkbench />} />
        {/* Retired 2026-08-23: the page was never only about recoding — it edits
            name, label and type too (design note §10.5). The redirect carries
            `?column=N`, which five surfaces deep-link. */}
        <Route
          path="datasets/:datasetId/recode"
          element={<LegacyRecodeRedirect />}
        />
        <Route path="datasets/:datasetId/append" element={<AppendImport />} />
        <Route path="documents" element={<DocumentsListPage />} />
        <Route path="documents/import" element={<DocumentImport />} />
        <Route path="documents/:documentId" element={<DocumentCodingWorkbench />} />
        {/* Observations — a recording coded on its own timeline (no transcript). */}
        <Route path="observations" element={<ObservationsListPage />} />
        <Route path="observations/import" element={<ObservationImport />} />
        <Route path="observations/:observationId" element={<ObservationWorkbench />} />
        <Route path="analysis" element={<AnalysisHubPage />} />
        <Route path="analysis/qualitative" element={<QualitativeAnalysisView />} />
        <Route path="analysis/quantitative" element={<AnalysisView />} />
        <Route path="analysis/canvas" element={<CanvasView />} />
        <Route path="analysis/canvas/compare" element={<CanvasCompareView />} />
        {/* #1898 — through `LegacyRedirect`, which builds an absolute path (#636:
            a relative `to` resolves against the ROUTE) and carries the query, so an
            old `…/analysis/integrated?canvas=3` bookmark opens that canvas. The
            literal `<Navigate>` it replaced dropped `?canvas=`. */}
        <Route path="analysis/integrated" element={<LegacyRedirect to="analysis/canvas" />} />
        <Route path="analysis/codebook" element={<CodebookView />} />
        {/* #35 variant B — the rating sweep. Grouped under `analysis` for the
            same reason the codebook is: it is CROSS-SOURCE and code-level, so
            it belongs to no single source list. */}
        <Route path="analysis/ratings" element={<RatingSweep />} />
        {/* Queue row 49 — bulk import of codings, including a machine
            layer. NOT under a source tab: it reaches every kind of
            material, so it hangs off the project rather than off one of
            them. Entry point: the TopRail Analysis menu. */}
        <Route path="coding-import" element={<CodingImport />} />
        <Route path="participants" element={<ParticipantsPage />} />
        {/* #1898 — the Quote Board tab, keeping whatever else the old address held. */}
        <Route path="starred" element={<LegacyRedirect to="analysis/qualitative" params={{ tab: 'quoteboard' }} />} />
        <Route path="memos-notes" element={<MemosNotesPage />} />
        <Route path="audit-trail" element={<AuditTrailPage />} />
      </Route>

      {/* Legacy redirects for old bookmarked URLs */}
      <Route path="/projects/:projectId/import" element={<ProtectedRoute><LegacyRedirect to="conversations/import" /></ProtectedRoute>} />
      <Route path="/projects/:projectId/variable-groups" element={<ProtectedRoute><LegacyRedirect to="datasets/variable-groups" /></ProtectedRoute>} />
      <Route path="/projects/:projectId/equivalence" element={<ProtectedRoute><LegacyRedirect to="datasets/variable-groups" /></ProtectedRoute>} />
      <Route path="/projects/:projectId/domains" element={<ProtectedRoute><LegacyRedirect to="datasets/variable-groups" /></ProtectedRoute>} />
      <Route path="/projects/:projectId/qualitative-analysis" element={<ProtectedRoute><LegacyRedirect to="analysis/qualitative" /></ProtectedRoute>} />
      {/* #1898 — no `/projects/:projectId/analysis` redirect here. One sat on this
          line and never fired: the nested `analysis` route above (the Analysis Hub)
          has the same path and wins, so an old bookmark from when `/analysis` was
          the quantitative page opens the Hub, one click from Quantitative. */}
      <Route path="/projects/:projectId/charts" element={<ProtectedRoute><LegacyRedirect to="analysis/quantitative" /></ProtectedRoute>} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <ZoomProvider>
          <TooltipProvider>
            <AppRoutes />
          </TooltipProvider>
        </ZoomProvider>
        {/* #938 — the toast's colour is decided in ONE place now. This used to
            be a `<Toaster>` carrying a `toastOptions.className` of mm tokens
            that could never apply (sonner's own two-attribute selector outranks
            a class), so every toast rendered white in dark mode. */}
        <ThemedToaster />
      </ThemeProvider>
    </AuthProvider>
  )
}
