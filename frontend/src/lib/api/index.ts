// Re-export client
export { default as api } from './client'
export { default } from './client'
export { setCsrfToken, ApiError } from './client'
export {
  extractApiError, serverDetailMessage, isServerRefusal, isNotFoundAnswer, isRequestTimeout, retryUnanswered,
  isUnanswered, writtenReason, saveFailureMessage, SAVE_FAILED_SENTENCE, NO_ANSWER_SENTENCE,
} from './error-utils'

// Downloads — the canonical blob→anchor helpers. Exported here because they
// were not reachable from the barrel, and six components hand-rolled their own
// copy rather than go looking (#743).
export { downloadBlob, extractFilename, namedBlob, EXPORT_TIMEOUT_MS, reportExportFailure } from './download'
export type { NamedBlob } from './download'

// Auth
export { authApi } from './auth'
export type { User, AuthStatus, Coder } from './auth'

// Projects
export { projectsApi } from './projects'
export type { Project, ProjectSummary, ProjectExportCeiling, RecentConversation, RecentDataset, RecentDocument, RecentObservation } from './projects'

// Conversations
export { conversationsApi } from './conversations'
export type { Conversation } from './conversations'

// Media (audio/video)
export { mediaApi } from './media'
export type { MediaUploadResponse, MediaOwnerKind } from './media'

// Observations (a recording coded on its own timeline — no transcript)
export { observationsApi } from './observations'
export type {
  Observation,
  ObservationSegment,
  SegmentationMode,
  SegmentationRequest,
  ClipPreview,
  ClipPreviewResponse,
  ClipCutResponse,
} from './observations'

// Segments
export { segmentsApi } from './segments'
export type { Segment, SegmentNoteInfo, SegmentExcerptInfo, AppliedCodeDetail, AppliedCodeIdentity } from './segments'

// Codes & Categories
export { codesApi, categoriesApi } from './codes'
export type { Code, CodeCategory, CategoryMergeResponse, CategoryBulkMoveResponse } from './codes'

// Coding
export { codingApi } from './coding'
export type { CodeApplyResult } from './coding'

// Speakers
export { speakersApi } from './speakers'
export type { Speaker } from './speakers'

// Participants
export { participantsApi } from './participants'
export type {
  Participant,
  ParticipantDetail,
  LinkedSpeakerInfo,
  DatasetRowInfo,
  LinkedDemographicValue,
  LinkableRow,
  LinkableRowMatch,
  LinkableRowsPage,
  WithdrawalReport,
  WithdrawalOutcome,
  PassageCounts,
  ParticipantCodes,
  ParticipantCodeCounts,
  CodeGroupCounts,
} from './participants'

// Notes
export { notesApi, allNotesApi } from './notes'
export type {
  Note,
  ListedNote,
  ObservationNote,
  AllNotesConvNote,
  AllNotesSpeaker,
  AllNotesConversation,
  AllNotesCommentNote,
  AllNotesRow,
  AllNotesColumn,
  AllNotesResponse,
} from './notes'

// Memos
export { memosApi } from './memos'
export type { Memo } from './memos'

// Excerpts
export { excerptsApi } from './excerpts'
export type {
  ExcerptNoteInfo,
  ExcerptResponse,
  ExcerptDetailResponse,
  QuotedExcerptCode,
  QuotedExcerptItem,
  QuotedExcerptsResponse,
  QuotedExcerptsParams,
} from './excerpts'

// Datasets & Recode
export { datasetsApi, recodeApi, DATASET_PAGE_SIZE } from './datasets'
export type {
  DatasetColumnPreview,
  DatasetColumnSummary,
  DatasetColumnsResponse,
  DatasetPreviewResponse,
  ExtraHeadingRows,
  OverlongRecord,
  OverlongRecords,
  DatasetColumnConfig,
  DatasetImportConfig,
  DatasetImportResponse,
  DatasetRowCreated,
  Dataset,
  DatasetList,
  RecodeDefinition,
  RecodeDefinitionSummary,
  RederivePlanItem,
  RederiveResult,
  RekeyRename,
  RekeyPlanItem,
  RekeyResult,
  ValueFrequency,
  ColumnFrequenciesResponse,
  CopyToResponse,
  DatasetColumn,
  DerivePlan,
  DeriveLabelCarryPlan,
  DeriveColumnResult,
  DatasetValueCell,
  DatasetDataRow,
  DatasetDataResponse,
  DatasetFilterOffer,
  LinkParticipantResponse,
  BulkLinkResultItem,
  BulkLinkSkippedItem,
  BulkLinkResponse,
  ManualColumnCreate,
  ManualColumnUpdate,
  ComputedColumnCreate,
  ComputedColumnUpdate,
  ComputedPreviewRow,
  ComputedPreviewResponse,
  DomainScoreColumn,
  DomainScoresResponse,
  ValueUpdate,
  ValueCellResponse,
  AppendMatchedColumn,
  AppendUnmatchedCsvColumn,
  AppendUnmatchedColumn,
  AppendPreviewRow,
  DatasetAppendPreviewResponse,
  DatasetAppendResponse,
  AppendColumnNames,
  DerivedNotFilled,
  ParticipantLinkReport,
  ProjectColumnInfo,
  ProjectColumnListResponse,
  MissingValuesResult,
  BulkMissingValuesResult,
  RemovalPlan,
  RemovalPlanGroup,
} from './datasets'

// Crosswalk (Path A — atomic move-members)
export { crosswalkApi } from './crosswalk'
export type {
  MoveMembersRequest,
  MoveMembersResponse,
  MoveMembersTargetMode,
} from './crosswalk'

// Equivalence Groups
export { equivalenceApi } from './equivalence'
export type {
  EquivalenceGroupColumnDefInfo,
  EquivalenceGroupColumnInfo,
  EquivalenceGroupResponse,
  EquivalenceGroupListResponse,
  BulkCreateResult,
  SuggestedGroupColumn,
  SuggestedGroup,
  EquivalenceSuggestResponse,
  ColumnMatchResult,
  FindMatchesResponse,
} from './equivalence'

// Analysis Domains
export { domainsApi } from './analysis-domains'
export type {
  DomainMemberInput,
  DomainMemberInfo,
  AnalysisDomainResponse,
  AnalysisDomainListResponse,
  BulkDomainCreateResult,
  DomainSuggestedItem,
  DomainSuggestion,
  DomainSuggestResponse,
} from './analysis-domains'

// Metrics
export { metricsApi } from './metrics'
export type {
  MetricType,
  InputSourceType,
  GroupingMode,
  ComputedResultResponse,
  MetricDefinitionResponse,
  MetricDefinitionSummaryResponse,
  MetricListResponse,
  ComputeAllResponse,
  QuickComputeSource,
  QuickComputeRequest,
  QuickComputeResponse,
  AnalysisColumnItem,
  AnalysisDatasetGroup,
  AnalysisDomainItem,
  AnalysisDemographicItem,
  AnalysisColumnsResponse,
  AnalysisCrossTabCell,
  ChiSquareResult,
  AnalysisCrossTabResponse,
  MatrixColumnInfo,
  MatrixRowItem,
  RowMatrixResponse,
} from './metrics'

// Materials
export { materialsApi } from './materials'
export type {
  MaterialCollectionResponse,
  MaterialCollectionListResponse,
  MaterialResponse,
  MaterialCollectionDetailResponse,
} from './materials'

// Correlations
export { correlationsApi } from './correlations'
export type {
  CorrelationCell,
  CorrelationMatrixResponse,
  RegressionResult,
  ScatterDataResponse,
  ScatterPair,
  ScatterMatrixResponse,
} from './correlations'

// Comparisons
export { comparisonsApi } from './comparisons'
export type {
  ComparableDataset,
  ComparableDatasets,
  GroupStat,
  TestResult,
  ComparisonRow,
  GroupComparisonResponse,
  QQPoint,
  QQSummary,
} from './comparisons'

// Statistical Tests
export { statisticalTestsApi } from './statistical-tests'
export type {
  StatisticalTestResponse,
  StatisticalTestListResponse,
  ComputeAllTestsResponse,
} from './statistical-tests'

// Code Analysis
export { codeAnalysisApi } from './code-analysis'
export { codingImportApi } from './coding-import'
export type {
  CodingImportTarget,
  CodingImportProblem,
  CodingImportCoderCandidate,
  CodingImportPreview,
  CodingImportDecision,
  CodingImportResult,
} from './coding-import'
export type {
  // THE source-kind enumeration — consumers key `Record<SourceKind, …>` off
  // this so a fifth kind fails to compile instead of silently disappearing.
  SourceKind,
  CodeFrequencyItem,
  CodeFrequencySummary,
  ContextSegment,
  CodedSegmentWithContext,
  ConversationSegmentGroup,
  ObservationSegmentGroup,
  QuoteRange,
  CodeSegmentsWithContextResponse,
  DemographicFilterValue,
  DemographicFilter,
  ConversationOption,
  DemographicFilterOptionsResponse,
  CooccurrenceCodeInfo,
  CooccurrenceMatrixResponse,
  CodedTextInfo,
  DatasetTextGroup,
  CodeTextsResponse,
  CodeAnalysisFilterParams,
  SourceFrequenciesRequest,
  CodeCountEntry,
  SourceGroupData,
  SourceEntry,
  SourceFrequenciesTotals,
  CodeInfo,
  SourceFrequenciesResponse,
  DemographicComparisonRequest,
  GroupTotal,
  GroupCodeStats,
  StatTestResult,
  ComparisonInterval,
  CodeComparisonEntry,
  DemographicComparisonResponse,
  SaturationPoint,
  SaturationResponse,
  SaturationParams,
  TextColumnInfo,
  ConsensusStatus,
  ReconciliationCoder,
  ReconciliationCodeInfo,
  ReconciliationConsensusContext,
  ReconciliationUnit,
  OpenCutDisclosure,
  UnitizingAlphaResponse,
  UnitizingCategoryResult,
  BinnedKappaResponse,
  BinnedKappaCodeResult,
  ReconciliationResponse,
  ReconciliationRatingConsensus,
  ReconciliationParams,
  RecomputeConsensusResponse,
  IrrCoderInfo,
  IrrCodeResult,
  IrrMagnitudeScale,
  IrrMagnitudeResult,
  IrrSetResult,
  IrrSetMemberResult,
  IrrSetConfusion,
  IrrThresholds,
  IrrResponse,
  IrrParams,
  MachineCodeAgreement,
  MachinePairAgreement,
  MachineAgreementResponse,
} from './code-analysis'

// Text Coding
export { textCodingApi, TEXT_PAGE_SIZE } from './text-coding'
export type {
  TextCodeApplyResult,
  TextQueryParams,
  TextCodingResponse,
  TextCodingListResponse,
  TextCodingRecord,
  RecordsListResponse,
  RecordContext,
  TextCodingColumn,
  CodingProgress,
  TextCodingViewConfig,
} from './text-coding'

// Text Analysis
export { textAnalysisApi } from './text-analysis'
export type {
  SubgroupFilter,
  CodeFrequencyBrief,
  FrequencySet,
  FilteredFrequenciesResponse,
  CrossTabRow,
  CrossTabulationResponse,
  CodeDensityGroup,
  CodeDensityResponse,
  ResponseLengthCode,
  ResponseLengthResponse,
} from './text-analysis'

// Search
export { searchApi } from './search'
export type {
  SegmentSearchResult,
  CodeSearchResult,
  ConversationSearchResult,
  NoteSearchResult,
  MemoSearchResult,
  DocumentSearchResult,
  ObservationSearchResult,
  TextSearchResult,
  CanvasSearchResult,
  ParticipantSearchResult,
  DatasetSearchResult,
  VariableSearchResult,
  SearchResults,
  SearchResponse,
  SearchEntityType,
} from './search'

// Export
export { exportApi } from './export'
export type { ExportOptions } from './export'

// Scratchpad
export { scratchpadApi } from './scratchpad'
export type { ScratchpadEntry } from './scratchpad'

// Data Quality
export { dataQualityApi } from './data-quality'
export type {
  VariableMissingSummary,
  MissingSummaryResponse,
  PatternRow,
  MissingPatternsResponse,
  McarEligibility,
  McarTestResult,
  McarTestResponse,
  DataQualityRequestBody,
} from './data-quality'

// Quote Board
export { quoteBoardApi } from './quote-board'
export type { QuoteBoardConfig } from './quote-board'

// Documents
export { documentsApi } from './documents'
export type {
  DocumentListItem,
  DocumentSegmentResponse,
  DocumentDetailResponse,
  DocumentImportResultItem,
  SegmentationPreviewSegment,
  SegmentationPreviewResponse,
  DocumentNote,
} from './documents'

// Codebook
export { codebookApi } from './codebook'
export type {
  CodebookTreeResponse,
  CodebookCategoryNode,
  CodebookCodeNode,
} from './codebook'

// Backup
export { backupApi, MAX_BACKUP_UPLOAD_BYTES } from './backup'
export type {
  BackupManifest,
  BackupStatus,
  BackupInfo,
  RestorePreview,
  RestoreResult,
  ProjectBackupSummary,
  SafetyCopyAct,
  SafetyCopyInfo,
  SafetyCopyPage,
} from './backup'

// Canvas
export { canvasApi } from './canvas'
export type {
  CanvasListItem,
  CanvasTheme,
  CanvasThemeRelationship,
  CanvasDetail,
  PendingItem,
  CanvasSnapshot,
  SnapshotDetail,
  SnapshotTheme,
  SnapshotRelationship,
  ThemeCreateRequest,
  ThemeUpdateRequest,
  ThemeRestoreRecord,
  ThemeDeleteResult,
  ThemeRestoreLost,
  ThemeRestoreResult,
} from './canvas'

// Project Portability
export { projectPortabilityApi } from './project-portability'
export type {
  ProjectExportManifest,
  ImportValidationResult,
  ProjectImportResult,
  CodebookImportResult,
  ExistingProjectInfo,
  ProjectImportMode,
  MergeCoderMatch,
  MergeCoderPreview,
  MergeReport,
  MergeDivergenceDetail,
  MergeDivergenceKind,
  CoderMapping,
  CoderMappingDecision,
  MergeCodeCandidate,
  MergeCodePreview,
  CodeMapping,
  CodeMappingDecision,
} from './project-portability'

// Joint displays (ROADMAP row 56) — the canvas node's numbers, pin suggestions and attribution
export { jointDisplayApi } from './joint-display'
export type {
  JointDisplayComputeRequest,
  JointDisplayComputeResponse,
  JointDisplayRowRequest,
  JointDisplayRowResult,
  JointDisplayStrandResult,
  JointDisplayStrandRequest,
  JointDisplayRowStrand,
  JointDisplayObservationCode,
  JointDisplayCodeStrand,
  JointDisplayCodeCell,
  JointDisplayVariableStrand,
  JointDisplayVariableCell,
  JointDisplayGroup,
  JointDisplayPassagesRequest,
  JointDisplayPassagesResponse,
  JointDisplayAnswerPassage,
  JointDisplayPinFact,
  JointDisplayPinFactsResponse,
  JointDisplayCasesRequest,
  JointDisplayCasesResponse,
  JointDisplayCaseFacts,
  JointDisplayCase,
  JointDisplayInactiveCode,
} from './joint-display'

// The audit-trail page (ROADMAP row 65)
export { auditTrailApi, AUDIT_TRAIL_KINDS } from './audit-trail'
export type {
  AuditTrailFilters, AuditTrailKind, AuditTrailLine, AuditTrailPage, AuditTrailPerson, AuditTrailStart, TrailThing,
} from './audit-trail'

// The "fully coded" mark (#1629)
export { codingMarksApi } from './coding-marks'
export type { CodingMark, CodingMarkSource, CodingMarkSourceType, CodingMarksResponse } from './coding-marks'

// Codes as participant variables (ROADMAP row 62)
export { codeVariablesApi } from './code-variables'
export type {
  CodeVariableBasis, CodeVariableProgress, CodeVariablesChoice, CodeVariableSource,
  CodeVariablesPreview, CodeVariablesSaved, CodeVariablesState,
} from './code-variables'

// Code sets (row 48) — a mutually exclusive group of codes read as one variable
export { codeSetsApi } from './code-sets'
export type {
  CodeSet,
  CodeSetClaimant,
  CodeSetMember,
  CodeSetListResponse,
  CodeSetSelectionResponse,
} from './code-sets'
