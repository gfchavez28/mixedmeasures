/**
 * #2199 — every door that renames a person or a source forgets the cached project pages.
 *
 * A name typed over with an ID stayed for up to a minute on whichever page its own list of query keys had
 * missed: the list on the Participants page was added to by #1152, #2055 and #2099, and *Memos & Notes*,
 * the Content tab's passages and the joint displays were still not on it. The titles of sources, which are
 * often a person's name, refreshed two or three keys each. `lib/project-cache.ts` needs no list.
 *
 * A door is found by what it CALLS: `<participants|conversations|documents|observations|datasets>Api.update`.
 * What it sits in (the `useMutation` options, else the nearest function) must call the forget. One that sends
 * a colour alone is no rename.
 *
 * ⚠️ It cannot show that the call works: `ParticipantsPage.rename-withdrawn.test.tsx` renames a person.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'

const RENAMES = /^(participants|conversations|documents|observations|datasets)Api\.update$/

interface Door { line: number; forgets: boolean }

function doorsIn(text: string, fileName: string): Door[] {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const doors: Door[] = []
  const calls = (node: ts.Node, name: string): boolean =>
    (ts.isCallExpression(node) && node.expression.getText(file) === name)
    || !!ts.forEachChild(node, child => calls(child, name) || undefined)
  const scopeOf = (node: ts.Node): ts.Node => {
    let nearest: ts.Node | null = null
    for (let at = node.parent; at; at = at.parent) {
      if (ts.isCallExpression(at) && at.expression.getText(file) === 'useMutation') return at
      if (!nearest && (ts.isFunctionLike(at))) nearest = at
    }
    return nearest ?? file
  }
  const onlyAColour = (call: ts.CallExpression) => {
    const sent = call.arguments[call.arguments.length - 1]
    return !!sent && ts.isObjectLiteralExpression(sent) && sent.properties.length > 0
      && sent.properties.every(p => p.name?.getText(file) === 'color')
  }
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && RENAMES.test(node.expression.getText(file)) && !onlyAColour(node)) {
      doors.push({
        line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        forgets: calls(scopeOf(node), 'forgetCachedProjectPages'),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return doors
}

describe('#2199 — a rename forgets the cached pages', () => {
  it('at every door', () => {
    const found = new Map<string, Door[]>()
    for (const path of sourceFiles({ ext: 'both', floor: 400 })) {
      const text = readFileSync(path, 'utf8')
      if (!text.includes('Api.update(')) continue
      const doors = doorsIn(text, path)
      if (doors.length) found.set(srcRel(path), doors)
    }
    expect([...found.keys()].sort()).toEqual([
      'pages/CodingWorkbench.tsx', 'pages/ConversationsListPage.tsx', 'pages/DatasetsListPage.tsx',
      'pages/DocumentCodingWorkbench.tsx', 'pages/DocumentsListPage.tsx', 'pages/ObservationImport.tsx',
      'pages/ObservationWorkbench.tsx', 'pages/ParticipantsPage.tsx',
    ])
    const silent = [...found].flatMap(([file, doors]) => doors.filter(d => !d.forgets).map(d => `${file}:${d.line}`))
    expect(silent).toEqual([])
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('and the scan would say so (its falsifier)', () => {
    const page = (after: string, sent = '{ name }') =>
      `const m = useMutation({ mutationFn: (name) => documentsApi.update(1, 2, ${sent}), onSuccess: () => { ${after} } })`
    expect(doorsIn(page('refresh()'), 'a.tsx')).toEqual([{ line: 1, forgets: false }])
    expect(doorsIn(page('forgetCachedProjectPages(q)'), 'a.tsx')).toEqual([{ line: 1, forgets: true }])
    expect(doorsIn(page('refresh()', '{ color }'), 'a.tsx')).toEqual([])
    expect(doorsIn('async function f() { await observationsApi.update(1, 2, { name: n }) }\nforgetCachedProjectPages(q)', 'a.tsx'))
      .toEqual([{ line: 1, forgets: false }])
  })
})
