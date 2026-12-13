Mixed Measures **__VERSION__** — a local-first desktop workspace for mixed-methods research: qualitative and quantitative data in one project, with shared participants, codes, and memos. Everything stays on your own computer — no account, no uploads, no telemetry.

**What's new in this release**

A way back when your data will not open, clearer charts, and many fixes found in testing. No
figure a test or summary reports changes, but charts can look different on the same data — the
upgrade notes in the [changelog](https://github.com/__REPO__/blob/main/CHANGELOG.md) list what
an upgrade changes. Coming from 1.8.0 or earlier, the changes of the releases in between come
with it; they are in the changelog too.

- **When your data will not open, the message now offers a way back.** If the database is damaged, the startup message offers *Restore the newest backup…*: it finds the newest backup that opens, says which one and what it holds, keeps your current data, and opens the app. If the system keychain was lost or reset, it offers *Import recovery key…*, which checks the key you saved from Settings before using it.
- **Restoring a backup works when your current data is damaged, and says whom it would bring back.** On an encrypted install a damaged database stopped the restore with a message about disk space; the restore now goes ahead and keeps the damaged data. Before you restore from Backup history, the backup's details name, by ID, any participant it holds who has since been withdrawn, so you can withdraw them again.
- **Charts print every value they can, and say when one does not fit.** Values on bar charts no longer run together or print over an interval line, another group's bar or the next answer; where they do not all fit, the larger ones are kept, and a line under the chart says how many are shown. A dumbbell chart with three or more groups gives each group a line of its own.
- **More groups told apart, and a *Patterns* option for print.** Grouped charts have eight colours where they had four; past eight, a colour comes round with stripes or dots. A new *Patterns* option beside *Color palette* puts a pattern on every group but the first, or draws the chart in black and white, for greyscale printing and for readers who cannot tell the colours apart.
- **Canvas exports carry the whole figure, readable.** A table wider than the Canvas now reaches Word whole, charts exported while the app is dark are drawn in light colours, and chart images use the app's own font.
- **Rating scales are easier to find and to set.** A code's rating scale can be set on the Codebook page and in its side panel, not only from a menu on a coding page, and every code list marks a code that has one.
- **Searching survey answers finds what is on screen.** A phrase copied from an answer that holds a line break or a run of spaces, or a word typed with the keyboard's apostrophe where the respondent wrote a curly one, now finds the answer in Text Coding's search and the project search.
- **Ctrl+C copies on the coding pages, and a typo no longer erases a number.** With a passage selected, Ctrl+C (Cmd+C) opened *New Code* instead of copying; the letter shortcuts now act only without Ctrl, Cmd or Alt. In the Data view, text a number variable cannot read was saved as an empty cell; the cell now keeps its value and says why.
- **A security update to the desktop runtime** (Electron 44.12.1), carrying the fixes of Chrome's 1 December update. Nothing changes in how the app behaves.

<!-- Update the next three paragraphs at every cut. The project-file cut-off is the last release that used the PREVIOUS .mmproject format, not a fixed number: 1.5.4 introduced format 7, 1.5.5 to 1.6.0 wrote it, 1.7.0 introduced format 8, and 1.8.0, 1.8.1 and 1.9.0 keep it. None of 1.8.0, 1.8.1 or 1.9.0 adds a database revision (the last is 1.7.0's), and neither 1.8.1 nor 1.9.0 adds a data repair, so from 1.8.x the first launch takes no pre-update copy (database.py takes it only when a migration is pending); from 1.7.0 it also runs 1.8.0's one data repair (#1799); from 1.6.0 or earlier it makes 1.7.0's changes and takes the copy. Whether 1.7.0 can reopen a 1.8.x or 1.9.0 database or every such project file was not checked, so no paragraph says. -->
- **Coming from 1.8.0 or 1.8.1, this update does not restructure your database**, so there is no database update to wait for and no copy taken before one. Project files keep the format 1.7.0 introduced.
- **Coming from 1.7.0, the same holds, and the first launch makes 1.8.0's one repair:** it removes the missing-value rules 1.7.0's *Also apply these missing values to the other N columns* could put on the rating scores the app keeps in the participant table, which left a matching score out of every mean, count and test. A figure over such a score can then differ from 1.7.0's, and the results saved over it are marked out of date until recomputed.
- **Coming from 1.6.0 or earlier? This update changes your database, and takes a copy first.** The first launch also makes 1.7.0's changes — it rebuilds ten tables so that a deleted item's number is never given to a new one, adds one index to your codings, removes the edit wording deleted sources left in the audit trail and upgrades the record of earlier withdrawals, so a project may ask you to repeat a withdrawal made before 1.5.8 — and, coming from a version before 1.6.0, the earlier versions' changes too. The copy needs free disk space about the size of your database. The startup screen says it is updating your data; keep Mixed Measures open until it finishes — a large project can take several minutes. If the update fails, it is undone completely and your previous version can still open the data. **Once __VERSION__ has updated your data, do not go back to an earlier version:** 1.6.0 and 1.5.8 refuse to open it and change nothing, and 1.5.7 and earlier cannot open it either and replace one of the copies taken before the update at each attempt, until none from before it is left. If something goes wrong, install __VERSION__ again. **Project files and backups saved by __VERSION__ do not open in 1.6.0 or earlier**, which says so and changes nothing, so a team that shares `.mmproject` files should update together; files from older versions still open here. **If your project matters to you, copy your data folder somewhere of your own before upgrading:** a copy you control is the only one the app's own rotation can never reach. Full details in the [changelog](https://github.com/__REPO__/blob/main/CHANGELOG.md).

## Which file should I download?

Pick the one for your computer and click it:

- **macOS** (Apple Silicon — M1 or later) → **[MixedMeasures-__VERSION__-mac-arm64.dmg](https://github.com/__REPO__/releases/download/v__VERSION__/MixedMeasures-__VERSION__-mac-arm64.dmg)**
- **Windows** → **[MixedMeasures-__VERSION__-win-x64.exe](https://github.com/__REPO__/releases/download/v__VERSION__/MixedMeasures-__VERSION__-win-x64.exe)**
- **Linux** → **[MixedMeasures-__VERSION__-linux-x86_64.AppImage](https://github.com/__REPO__/releases/download/v__VERSION__/MixedMeasures-__VERSION__-linux-x86_64.AppImage)**

> **Not sure if your Mac is Apple Silicon?** Click the Apple menu (top-left) → **About This Mac**. If the **Chip** line says "Apple M1" (or any later Apple chip), this is the right file. Older Intel Macs aren't supported in this release.

<!-- Requirements: re-check at every cut. macOS from electron/package.json build.mac.minimumSystemVersion (the release's "macOS floor" step proves it against every binary); Windows from Electron's own README "Platform support"; Linux from the AppImage's highest GLIBC_ symbol version (2.38 measured on v1.5.5 — the frozen backend's libraries, collected on the ubuntu-24.04 runner). -->
**What it runs on**

- **macOS 14 (Sonoma) or later**, on Apple Silicon. A Mac on an older version is not offered this update; every Apple Silicon Mac can be updated to macOS 14.
- **Windows 10 or 11**, 64-bit.
- **Linux**, 64-bit, with glibc 2.38 or newer — Ubuntu 24.04 or later, for example.

You can **ignore the other files** in the Assets list below (the `.blockmap` and `.yml` files) — the app uses those for updates; you don't need to download them.

## First launch

The Windows and macOS installers are signed (and notarized on macOS), so the verified publisher is **George Chavez**; the Linux AppImage is not signed. Because the app is new and independent, your system may show a one-time prompt the first time you open it. This is normal and fades as more people install it — it is not a sign that anything is wrong.

- **macOS:** drag Mixed Measures to your Applications folder. If it doesn't open on a double-click, right-click it → **Open**.
- **Windows:** if you see "Windows protected your PC," click **More info → Run anyway** (you'll see *George Chavez* listed as the publisher).

See the [README](https://github.com/__REPO__#readme) to get started.
