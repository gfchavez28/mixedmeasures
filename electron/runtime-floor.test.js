const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

// The shipped Electron runtime has a floor that no auditor holds (#1093).
//
// `electron` lives in devDependencies (electron-builder supplies it), so every
// `npm audit --omit=dev` gate skips it by construction. And on 2026-09-28 all six of
// electron/electron's 08-29 advisories returned 404 from GitHub's global advisory
// database, so the full-tree audit and Dependabot were blind to it as well: v1.5.2,
// v1.5.3 and v1.5.4 shipped 42.8.1 while four of those advisories named it. A lockfile
// edit, a revert or a careless install can take the runtime back below the fixes with
// every gate green. This file is the assertion (dependency-security.md §1a: a floor the
// auditor cannot hold needs its own).
//
// FLOOR is the version last taken ON PURPOSE, not the lowest safe one. On the 44 line
// (#1100, 2026-10-04) the security floor is lower than what was taken:
//   - GHSA-qmv3-fv6v-rmhq, the one 08-29 advisory whose mechanism applies here (a
//     compromised renderer poisoning the sandboxed preload's code cache; main.js runs
//     `sandbox: true` with preload.js), is fixed from 44.0.0-beta.6;
//   - the two CISA-KEV V8 bugs are fixed from 44.2.0 (CVE-2026-85046, backport #53479)
//     and 44.4.0 (CVE-2026-87491, #53769), and natively from 44.4.2;
//   - 44.4.0 and 44.4.4 also fix two events this shell listens to (`unresponsive` after
//     sleep on Windows; `ready-to-show` never firing for some hidden windows).
// 44.5.1 was the line's head as taken at that move. 1.5.8 takes 44.9.3 (#1366), the head on
// 2026-10-24, and here the floor IS a security floor:
//   - GHSA-jr5w-w6x2-84p9 (high, 2026-10-22): compromised eMudhra intermediate certificates,
//     blocked in Chromium networking and in Node tls/https/fetch from 44.9.1. The update
//     check is this app's one outbound TLS connection, and on Linux nothing behind TLS
//     checks the AppImage it downloads. 44.9.0 is NOT enough: it is what a bare
//     `npm update electron` resolved on 2026-10-24 under the 7-day window, and GHSA-jr5w
//     names it.
//   - 44.7.2's fix for an interrupted Squirrel.Mac install leaving an app macOS calls
//     "damaged" (#54844), on the path electron-updater's MacUpdater drives;
//   - 44.9.3's 69 upstream ANGLE, Chromium, PDFium, Skia and V8 backports (#55149).
// Taken 2026-10-28 over 44.10.0 (10-27, inside the window), whose release notes were read
// that day: its named fixes (Node 24.22.1's CVEs) reach no Node API this shell calls
// (RELEASING §1b's 1.5.8 block).
// 1.7.0 takes 44.11.2 (2026-11-18, the 11-17 /security-audit's B1), again a security floor:
//   - CVE-2026-125350, a use-after-free in Chromium's libxslt pattern-match cache (crbug
//     582442907), exploited in the wild (Chrome's 11-09 post) and CISA-KEV from 2026-11-10.
//     Its fix, Chromium 61cab3f77203, is backported in #55709 and released in 44.11.1;
//     44.9.3 does not carry it, and no Electron advisory names it.
//   - 44.11.2's distrust of eMudhra's revoked RSA intermediates (#55743, jr5w's family), on
//     the update check's TLS. For that fix it was taken by name with the 7-day window
//     overridden (`--min-release-age=0`), six days after its release.
// Not taken, read 11-17/11-18: 44.11.3 (an Extensions UAF among ~35 backports, with an edit
// outside patches/) and 44.11.4 (11-18: Node 24.22.3's security release, whose HTTP/2 and TLS
// fixes reach no Node API this shell calls — a loopback `http.get` and `net.createServer`).
// 1.9.0 takes 44.12.1 (2026-12-10, #1795: "1.9.0 takes the newest admitted 44.x at its start",
// decided 11-26), the day the 7-day window admitted it, with no override:
//   - #56149: 232 upstream ANGLE, Chromium, Dawn, dxc, ICU, leveldb, libvpx, Skia and V8
//     cherry-picks, the backport of Chrome 158.0.8127.107's 12-01 security update (229 CVEs, 21
//     critical; none reported exploited). No Electron advisory names 44.11.2; this is the
//     line's fixes since 44.11.2 (44.11.3–44.11.6, 44.12.0's Node 24.23.0), not a named floor.
//   - Squirrel.Mac did not move: between 44.11.2 and 44.12.1 DEPS changes only node_version,
//     and patches/squirrel.mac is untouched.
// Not taken, read 12-10: 44.12.2 (npm 12-08 19:43Z, inside the window): a Windows fix for the
// Ctrl+C handling of a detached launch's child consoles (this shell stops its engine with
// `taskkill`), a new way of generating LICENSES.chromium.html (the file check-notices.js
// reads) and four Chromium-patch removals touching the sandboxed renderer — no security fix
// (its three cherry-pick patch files changed only by offsets).
// The release after 1.9.0 takes 44.13.3 (2026-12-28, that day's /security-audit's B2), the line's
// newest, past the 7-day window with no override. A judgment, not a named floor: no Electron
// advisory names 44.12.1 and no Chrome post reports an exploit. What it adds:
//   - two media-reader fixes in ffmpeg's mov.c (#56361: heap-buffer-overflow, in its own words).
//     This app plays MP4, MOV and M4A files other people send, so this is the reachable part;
//   - #56261 and #56356, the backports of Chrome's 12-08 and 12-15 security updates, and Node
//     24.24.0 (its 13 CVEs reach no Node API this shell calls).
//   - 44.13.1 to 44.13.3 have EMPTY release notes: read the commits between the tags, not the notes.
//   - Squirrel.Mac did not move (DEPS pin fffea30e, patches/squirrel.mac identical).
// Known to be missing: most of Chrome's 12-17 update (2 of its 16 bug ids are cited in patches/).
//
// A MAJOR move fails here until FLOOR moves with it, deliberately. A patched version is
// per LINE (qmv3 is fixed in 42.10.0, 43.5.0 and 44.0.0-beta.6; jr5w in 42.11.16, 43.8.1,
// 44.9.1 and 45.0.0-beta.6), so a bare "44.13.3 or higher" would wave through the next
// line's early releases, which can lack a fix that was backported here.
// Whoever changes the major reads that line's advisories and sets FLOOR to the version
// they took. ⚠️ The move after 44 also needs #1121 first: Electron 46 removes the
// synchronous safeStorage calls key-manager.js uses.
const FLOOR = '44.13.3'

// The shipped updater's YAML reader has a floor of the same kind. GHSA-2xrw-5p2q-h55j (high,
// js-yaml's own repository, 2026-12-06: aliases in list-shaped keys use unbounded memory) is
// fixed in 4.3.3 and returned 404 from GitHub's global database on 2026-12-28, so the
// production audit passed 4.3.2. electron-updater declares ^4.1.0, which admits both.
const JS_YAML_FLOOR = '4.3.3'

const ELECTRON_DIR = __dirname
const pkg = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package.json'), 'utf8'))
const lock = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package-lock.json'), 'utf8'))

/** '42.11.8' → { core: [42, 11, 8], pre: '' }; anything else → null. */
function parse(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' } : null
}

function compareCore(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

const floor = parse(FLOOR)

test('FLOOR itself parses as a stable release', () => {
  assert.ok(floor, `FLOOR ${FLOOR} does not parse`)
  assert.equal(floor.pre, '')
})

test('the locked electron is a stable release on FLOOR\'s line, at or above it', () => {
  const entry = lock.packages['node_modules/electron']
  assert.ok(entry, 'package-lock.json has no node_modules/electron entry')
  const locked = parse(entry.version)
  assert.ok(locked, `locked electron version ${entry.version} does not parse`)
  assert.equal(locked.pre, '', `the shipped runtime must be a stable release, not ${entry.version}`)
  assert.equal(
    locked.core[0], floor.core[0],
    `electron ${entry.version} is on a different major than FLOOR ${FLOOR}. A major move is a ` +
    `deliberate decision: read that line's advisories (a patched version is per line) and set ` +
    `FLOOR in this file to the version taken.`,
  )
  assert.ok(
    compareCore(locked.core, floor.core) >= 0,
    `electron ${entry.version} is below FLOOR ${FLOOR} — the runtime has gone back below security ` +
    `fixes no audit gate can see (#1093).`,
  )
})

test('every shipped js-yaml is at or above its floor', () => {
  // Every copy in the production tree, not only the hoisted one: a parent that pins its own
  // would nest a second. `dev` marks the packages electron-builder leaves out.
  const shipped = Object.entries(lock.packages)
    .filter(([where, entry]) => where.endsWith('node_modules/js-yaml') && !entry.dev)
  assert.ok(shipped.length > 0, 'no shipped js-yaml found; if electron-updater dropped it, drop this floor')
  const least = parse(JS_YAML_FLOOR)
  for (const [where, entry] of shipped) {
    const locked = parse(entry.version)
    assert.ok(locked && locked.pre === '', `${where} ${entry.version} is not a stable release`)
    assert.ok(
      compareCore(locked.core, least.core) >= 0,
      `${where} is ${entry.version}, below ${JS_YAML_FLOOR} (GHSA-2xrw-5p2q-h55j)`,
    )
  }
})

test('the declared range cannot resolve below FLOOR', () => {
  const spec = pkg.devDependencies && pkg.devDependencies.electron
  assert.ok(spec, 'package.json declares no electron devDependency')
  // `^x.y.z` or an exact `x.y.z`: both floors are x.y.z. Any other form (`~`, `>=`, `x`,
  // a range) is refused rather than interpreted, so a fresh resolution cannot land below FLOOR.
  const m = /^\^?(\d+\.\d+\.\d+)$/.exec(spec)
  assert.ok(m, `electron is declared as "${spec}"; declare "^${FLOOR}" (or an exact version)`)
  const declared = parse(m[1])
  assert.equal(declared.core[0], floor.core[0], `declared "${spec}" is not on FLOOR ${FLOOR}'s major`)
  assert.ok(
    compareCore(declared.core, floor.core) >= 0,
    `declared "${spec}" admits versions below FLOOR ${FLOOR}; raise it to "^${FLOOR}"`,
  )
})
