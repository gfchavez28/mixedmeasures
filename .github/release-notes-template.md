Mixed Measures **__VERSION__** — a local-first desktop workspace for mixed-methods research: qualitative and quantitative data in one project, with shared participants, codes, and memos. Everything stays on your own computer — no account, no uploads, no telemetry.

**What's new in this release**

A fix release. Two numbers could be wrong without any warning, and both are corrected — marked
🔴 below. It also carries a security update. Coming from 1.7.0 or earlier, 1.8.0's changes come
with it; they are in the [changelog](https://github.com/__REPO__/blob/main/CHANGELOG.md).

- 🔴 **Choosing *Welch's t-test* for three or more groups no longer tests just the first two.** It compared the first two groups in the list and named neither them nor the rest. A t-test compares two groups, so the comparison now shows "—" with the reason and what to do instead: choose *Auto* or *One-way ANOVA*, or exclude groups until two remain. A saved chart or Canvas chart that used it shows the same, and a Canvas chart says its figures have changed.
- 🔴 **The R script's group comparisons now put the two groups the same way round as the app.** Where a grouping variable's own order differs from the order the app lists its groups in (an ordinal scale with Low and High, which the app lists High first), the script's t-test printed t and its confidence interval with the opposite sign. The p-value was the same.
- **A security update to the library that handles moving between pages** (react-router 8.5.1). It clears six published advisories. One of them reached this app: a specially crafted address could make matching it slow. Nothing changes in how the app behaves.

<!-- Update the next three paragraphs at every cut. The project-file cut-off is the last release that used the PREVIOUS .mmproject format, not a fixed number: 1.5.4 introduced format 7, 1.5.5 to 1.6.0 wrote it, 1.7.0 introduced format 8, and 1.8.0 and 1.8.1 keep it. Neither 1.8.0 nor 1.8.1 adds a database revision (the last is 1.7.0's), and 1.8.1 adds no data repair, so from 1.8.0 the first launch takes no pre-update copy (database.py takes it only when a migration is pending); from 1.7.0 it also runs 1.8.0's one data repair (#1799); from 1.6.0 or earlier it makes 1.7.0's changes and takes the copy. Whether 1.7.0 can reopen a 1.8.x database or every 1.8.x project file was not checked, so no paragraph says. -->
- **Coming from 1.8.0, this update does not restructure your database**, so there is no database update to wait for and no copy taken before one. Project files keep the format 1.7.0 introduced.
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
