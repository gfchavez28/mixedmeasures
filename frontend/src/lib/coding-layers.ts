import type { Coder } from '@/lib/api'

/**
 * The stored `coder_type` of a MACHINE coder (#989) — labels a model produced
 * elsewhere, loaded in as a file.
 *
 * 🔴 The wire value is `'ai'` and the NAME is the claim: `User.coder_type`
 * reserved `'ai'` in D14 and renaming the column would be a migration for
 * nothing. Mirrors `backend/app/auth.py::CODER_TYPE_MACHINE`.
 */
export const MACHINE_CODER_TYPE = 'ai'

/**
 * Is this coder a machine?
 *
 * ⚠️ `coder_type` is OPTIONAL on the wire, so an absent value must read as
 * HUMAN — a payload from a server that predates the field describes a person.
 * The fail-closed direction here is the OPPOSITE of the server's: treating
 * unknown as machine would quietly drop real colleagues out of every
 * reliability surface.
 */
export const isMachineCoder = (coder: Pick<Coder, 'coder_type'>): boolean =>
  coder.coder_type === MACHINE_CODER_TYPE

/**
 * The coding LAYER a surface is reading (Track J · J2-5; the machine layer #989).
 * Mirrors `backend/app/services/coding_layers.py::VALID_LAYER_SCOPES`, which also
 * builds the routers' `layer_scope` query-parameter pattern from that tuple — so
 * a value this file offers and that file does not know answers 422, and the
 * cross-language contract test is what keeps the two lists equal.
 *
 * - `human`     — people's coding (the default). Excludes consensus AND machine.
 * - `consensus` — the derived agreement layer, present only once it exists.
 * - `machine`   — labels a model produced elsewhere, loaded in as a file.
 */
export type LayerScope = 'human' | 'consensus' | 'machine'

export const LAYER_SCOPES: readonly LayerScope[] = ['human', 'consensus', 'machine']

/**
 * What each layer is CALLED on screen, and what it means.
 *
 * `satisfies Record<LayerScope, …>` on purpose: a fourth layer must not be able
 * to fall through to whichever branch happens to be the `else`. That is the
 * stated-basis family's rule (b) — a new variant is a COMPILE error where it can
 * be — and #941's, where a ternary chain's final arm silently became the default
 * for a value nobody had considered.
 */
export const LAYER_SCOPE_META = {
  human: {
    label: 'Coders',
    description: 'Coding done by the people on this project.',
  },
  consensus: {
    label: 'Consensus',
    description: 'The agreed layer, derived where coders applied the same codes.',
  },
  machine: {
    label: 'Machine',
    description:
      'Codes imported from a model. Never counted as a coder in agreement figures.',
  },
} satisfies Record<LayerScope, { label: string; description: string }>

export const layerScopeLabel = (scope: LayerScope): string => LAYER_SCOPE_META[scope].label

export interface LayerAvailability {
  /** A consensus layer has been materialised for this project (DEC-A). */
  consensusAvailable: boolean
  /** The roster holds ≥1 machine coder (#989). */
  hasMachineCoders: boolean
}

/** Does this roster contain a machine coder? The one derivation; never inline the compare. */
export const rosterHasMachineCoders = (coders: readonly Coder[]): boolean =>
  coders.some(isMachineCoder)

/**
 * The layers a surface may offer, in display order.
 *
 * 🔴 `human` is ALWAYS present and always first — it is the default every
 * endpoint falls back to, so a picker that could omit it would be able to leave
 * a surface with no way back to the reading everything else assumes.
 *
 * ⚠️ A layer is offered only when it can actually return something: consensus
 * only once it exists, machine only once a machine coder is on the roster.
 * Offering an empty layer is the #806 shape — a control whose selection the
 * server answers with nothing.
 */
export function availableLayerScopes(availability: LayerAvailability): LayerScope[] {
  const scopes: LayerScope[] = ['human']
  if (availability.consensusAvailable) scopes.push('consensus')
  if (availability.hasMachineCoders) scopes.push('machine')
  return scopes
}

/**
 * Should the layer picker render at all?
 *
 * There must be somewhere to go: with only the human layer available the control
 * is a one-option group that reports state nothing can change. This replaces the
 * two hand-rolled `multiCoder && consensusAvailable` gates that each also
 * restated the option list inline — which is why adding a third layer would
 * otherwise have needed both to be found.
 */
export const showLayerPicker = (availability: LayerAvailability): boolean =>
  availableLayerScopes(availability).length > 1

/**
 * The layer a surface actually SENDS: the preference while it is offered, else
 * `human` (#1038 g).
 *
 * 🔴 `CrossAnalysisPanel` derived this as `pref === 'consensus' && consensusAvailable
 * ? 'consensus' : 'human'` — written before the machine layer existed, so a picker
 * OFFERING *Machine* sent `human` when it was chosen and snapped back to *Coders*.
 * Deriving from `availableLayerScopes` means a fourth layer cannot be offered by
 * the picker and dropped by the request.
 */
export function effectiveLayerScope(pref: LayerScope, availability: LayerAvailability): LayerScope {
  return availableLayerScopes(availability).includes(pref) ? pref : 'human'
}

/**
 * Whether each non-default layer's availability has been ANSWERED (#1791) —
 * `consensus`: the project's consensus status; `machine`: the project's coder
 * coverage. Keyed by every layer but `human`, so a fourth layer does not compile
 * until it says what answers for it.
 */
export type LayerAnswers = Record<Exclude<LayerScope, 'human'>, boolean>

/**
 * Is a saved layer KNOWN to be unavailable — the one question a page may RESET a
 * saved layer on (#1791)?
 *
 * 🔴 Never "not in `availableLayerScopes`" alone: before the lists answer every
 * non-default layer reads unavailable (an unanswered consensus status is
 * `exists: false`; an unanswered coverage has no machine coder), so a link,
 * bookmark, Back or reload onto the Consensus layer was reset to Coders on the
 * first frame and the URL rewritten, with nothing on screen saying the layer had
 * changed. `list-load-state.md` §1 (no claim on an unanswered list) and
 * `url-state.md` §1 (an effect that writes the URL writes only when something is
 * actually invalid). An answer that never comes (a failed request) leaves the
 * saved layer as it is.
 */
export function layerKnownUnavailable(
  scope: LayerScope,
  availability: LayerAvailability,
  answered: LayerAnswers,
): boolean {
  if (scope === 'human') return false
  if (!answered[scope]) return false
  return !availableLayerScopes(availability).includes(scope)
}

/**
 * The layers a picker OFFERS while the page holds `scope` (#1791's review).
 *
 * The available layers, plus the layer in force when its own list has not answered (loading,
 * or failed) — the page KEEPS that layer, so the picker must name it and show it selected.
 * Offering only the available ones left a page showing consensus coding with no word saying so
 * (a failed status: no picker at all) or a picker with nothing selected and no tab stop (while
 * loading). Display order is `LAYER_SCOPES`'.
 */
export function offeredLayerScopes(
  scope: LayerScope,
  availability: LayerAvailability,
  answered: LayerAnswers,
): LayerScope[] {
  const available = availableLayerScopes(availability)
  const keep = scope !== 'human' && !answered[scope]
  return LAYER_SCOPES.filter(s => available.includes(s) || (keep && s === scope))
}

/**
 * #1814 — WHOSE coding a page that WITHHOLDS (blind mode's act) asks for, per layer.
 *
 * Blind mode is about PEOPLE: it withholds a colleague's coding, and a model is not a colleague
 * (#989). Under the people's layer that scope is the viewer alone (DEC-G). Under the Machine
 * layer it is this project's MODELS — sent as the viewer's id, as it was until #1814, the server
 * narrowed WITHIN the machine layer to the viewer and the layer read empty on every view. The
 * model ids come from THIS project's coverage, never the roster (#1791: the active roster leaves
 * out an archived model the project still holds); while they are unknown, or the project has
 * none, the scope stays the viewer's (fail closed — an empty layer, never a colleague's coding).
 * Under Consensus the server drops any coder scope (one synthetic coder), so the viewer's id
 * stays what is sent, as before. ⚠️ A CLIENT lens takes the viewer's id under Consensus too, and
 * must: *By Source* reads the workbench payload, which carries people's and a model's codings
 * and no consensus rows whatever the layer — no narrowing there would show colleagues' chips.
 *
 * Returns `null` only for an unknown viewer, where the caller keeps its own fallback (a lens
 * allows no attributed coding then — #1541's rule).
 */
export function withheldCoderScope(
  layer: LayerScope,
  selfId: number | null,
  projectMachineIds: readonly number[] | null,
): readonly number[] | null {
  if (layer === 'machine' && projectMachineIds != null && projectMachineIds.length > 0) {
    return projectMachineIds
  }
  return selfId != null ? [selfId] : null
}

/**
 * #1814 / #1877 — the ids of the MODELS that coded this project, from its coverage
 * (`codeAnalysisApi.coderCoverage`), ascending: `withheldCoderScope`'s third argument. One
 * derivation for `useProjectCoderKinds` (the pages) and the Canvas export, which runs outside
 * React and asks the coverage itself. Archived models count (their codings stay on the layer).
 */
export function projectMachineIds(
  coverage: readonly { user_id: number; coder_type?: string }[],
): number[] {
  return coverage.filter(isMachineCoder).map(c => c.user_id).sort((a, b) => a - b)
}

/**
 * #1990 — the same models' NAMES, by id, from the same coverage: what a Machine-layer Timeline's
 * caption says it shows. Coverage names an archived model, which the roster does not; a model's
 * name is not a colleague's, so blind mode does not withhold it (#1877).
 */
export function projectMachineNames(
  coverage: readonly { user_id: number; username: string; coder_type?: string }[],
): ReadonlyMap<number, string> {
  return new Map(coverage.filter(isMachineCoder).map(c => [c.user_id, c.username] as const))
}

/**
 * #1990 — the layer, in a saved figure's automatic name: nothing on the people's layer, else
 * ` · Machine layer` / ` · Consensus layer` (`LAYER_SCOPE_META`'s label). Before it a Machine-layer
 * figure and its people's twin were both "5 codes" in the Materials drawer and on the Canvas.
 */
export function layerNameSuffix(scope: LayerScope): string {
  return scope === 'human' ? '' : ` · ${LAYER_SCOPE_META[scope].label} layer`
}

/**
 * #1814 — whether a blind-scope NOTICE ("only your own coding") is true on this layer, for a
 * surface whose read FOLLOWS the layer: only the people's layer is narrowed to the viewer. Under
 * Consensus the aggregate shows (DEC-H) and under Machine the model's coding shows, so the
 * sentence would be false there. (*By Source* reads no layer — its notice holds on all but
 * Machine, where its lens shows the model's chips.)
 */
export const blindNoticeApplies = (blind: boolean, layer: LayerScope): boolean =>
  blind && layer === 'human'

/**
 * Narrow an untrusted value (a URL param, a persisted preference) to a layer this
 * build knows, falling back to `human`.
 *
 * ⚠️ The fallback is the DEFAULT rather than a refusal: a saved `machine` scope
 * surviving into a project whose machine coder was archived must land the reader
 * on people's coding, not on an error or an empty screen.
 */
export const asLayerScope = (value: unknown): LayerScope =>
  LAYER_SCOPES.includes(value as LayerScope) ? (value as LayerScope) : 'human'
