Mixed Measures **__VERSION__** — a local-first desktop workspace for mixed-methods research: qualitative and quantitative data in one project, with shared participants, codes, and memos. Everything stays on your own computer — no account, no uploads, no telemetry.

**What's new in this release**

Compare people by the codes applied to them, see one person's material in one place, and read who
did what in a project. There is also a user guide, and many fixes found in testing. Some results
look different after the update, and some earlier work is worth checking: the upgrade notes in the
[changelog](https://github.com/__REPO__/blob/main/CHANGELOG.md) say what. Coming from 1.8.1 or
earlier, the changes of the releases in between come with it; they are in the changelog too.

- **Compare people by the codes applied to them.** Select a code in the Codebook and choose *Analyze › Compare scores by this code* to see whether the people it was applied to score differently from the rest. Codes can also become variables of the participant table, to compare a survey or group a chart by. A person is left blank until you have marked all of their material as fully coded, so nobody is called *Not applied* because you had not read that far.
- **Each participant has a page.** The codes applied to what they said, how many people with the same role have each, their quotes, their records and your memos about them, with a link to every place. Open it from the Participants page, a turn, a quote or Search.
- **You can read who did what in a project, and when.** *Audit Trail*, at the foot of the Overview page, lists what was done, a sentence for each act, and can be narrowed by person, kind of work or day.
- **An ID typed over a name now replaces it.** Earlier versions kept the name from the transcript in the project file, in the activity log and under quotes on a Canvas. The first start removes them. **Copies you have already made or shared still hold them**, and the changelog lists what to check before you share a project again.
- 🔴 **Stars now allow for how many tests a table holds.** A correlation matrix and a group comparison adjust their p-values for the number of tests (Holm's method), and a comparison of codes allows for every code, not only the ones you ticked. Some stars will be gone, also in saved charts. No test's own p-value has changed.
- 🔴 **The exported R script gives the app's figures.** It could print another share or average, run another test, or stop part-way. If you have quoted a figure from it, export it again.
- 🔴 **A grouped chart's *N* counts everyone in it, and typing 10 on a rating scale rates 10.** *Chart N* gave the size of the largest group. A typed 10 was saved as 1, and the 0 could rate the next segment. The changelog says how to check both.
- **Imports read the files people actually have.** A CSV saved the usual way from Excel on Windows opens, the extra heading rows of a Qualtrics or SurveyMonkey file no longer become people, Excel files that lost columns or records are read whole, and a transcript without speaker names is divided into turns. The upgrade notes list earlier imports worth checking.
- **Sort, filter and search the records of a dataset**, without changing your analyses or exports, and review the ratings you have given on the Ratings page.
- **A Canvas shows your charts and quotes as they are now.** A chart is drawn with the type, intervals, order and sample sizes you saved, and a quote follows when you correct its line or rename its source, in every report you export.
- **There is a [user guide](https://github.com/__REPO__/blob/main/guide/README.md):** short pages, one task each.
- **Security updates:** the desktop runtime (Electron 44.13.3) carries most of the fixes of Chrome's 8 and 15 December updates, and files made to do harm can no longer hold up the app or put a picture from elsewhere on your computer into a report.

<!-- Update the next four paragraphs at every cut. Facts for 1.10.0, each read in the code at the release commits (2026-12-29): 1.7.0 to 1.9.0 all sit at revision bdf1ffd93239 and 1.10.0 adds four, so an update is pending, and the copy taken, from EVERY version. Format 9 is 1.10.0's (8: 1.7.0 to 1.9.0; 7: 1.5.4 to 1.6.0). 1.5.8 to 1.9.0 refuse a newer database at startup and change nothing (#1476); 1.5.7 and earlier take a copy at each try. Backups: 1.5.4 to 1.9.0 refuse a newer one at the preview (#1026); 1.5.3 and earlier only warn, restore it, and then cannot start. From 1.7.0 the first launch also runs 1.8.0's repair (#1799); from 1.6.0 or earlier, 1.7.0's changes too. A release with NO revision needs the first paragraph rewritten: no copy is taken then. -->
- **This update changes your database, and takes a copy first, whichever version you come from.** The copy needs free disk space about the size of your database. The startup screen says it is updating your data; keep Mixed Measures open until it finishes — a large project can take several minutes. If the update fails, it is undone completely and your previous version can still open the data. **That copy, and every backup or file made earlier, still holds the names this update removes.**
- **Once __VERSION__ has updated your data, do not go back to an earlier version.** 1.5.8 to 1.9.0 refuse to open it and change nothing. 1.5.7 and earlier cannot open it either, and replace one of the copies taken before the update at each attempt, until none from before it is left. If something goes wrong, install __VERSION__ again.
- **Project files saved by __VERSION__ do not open in any earlier version**, which says so and changes nothing, so a team that shares `.mmproject` files should update together. Files from older versions still open here. Backups do not go back either: 1.5.4 to 1.9.0 refuse one. Do not restore one in 1.5.3 or earlier, which accepts it and then cannot start.
- **If your project matters to you, copy your data folder somewhere of your own before upgrading:** a copy you control is the only one the app's own rotation can never reach. Coming from 1.7.0, the first launch also makes 1.8.0's one repair, to rating scores left out by a missing-value rule; coming from 1.6.0 or earlier, it makes 1.7.0's changes too, and a project may ask you to repeat a withdrawal made before 1.5.8. Full details in the [changelog](https://github.com/__REPO__/blob/main/CHANGELOG.md).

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
