/**
 * #1839 — the Canvas Outline item's accessible name.
 *
 * The item is a button named by its content, so Chrome's tree read it as
 * `button "Implementation barriers Q N 2 The training we did get was fine, …"`: the `Q` and `N`
 * badges say whether the section holds qualitative and quantitative materials only by a solid
 * or dashed border (the words were in a hover tooltip), the *No tags* mark is an `aria-hidden`
 * icon with its words in a tooltip, the number is unlabelled, and the previews line under it
 * joined the name. This names the section, says each badge's state in the tooltips' own words,
 * and counts the materials. The previews line becomes the button's description instead.
 *
 * WCAG 2.5.3: the name starts with the section's visible name and contains its visible count.
 */

export interface OutlineIntegration {
  hasQual: boolean
  hasQuant: boolean
  hasAnyTag: boolean
}

export function outlineItemName(
  sectionName: string,
  materialCount: number,
  integration: OutlineIntegration | null,
): string {
  const count = `${materialCount} ${materialCount === 1 ? 'material' : 'materials'}`
  if (!integration) return `${sectionName}, ${count}`
  const facts = [
    integration.hasQual ? 'qualitative materials' : 'no qualitative materials',
    integration.hasQuant ? 'quantitative materials' : 'no quantitative materials',
    ...(integration.hasAnyTag ? [] : ['no tags']),
  ]
  return `${sectionName}: ${facts.join(', ')}; ${count}`
}
