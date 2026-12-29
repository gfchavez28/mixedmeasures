# Export to Excel, Word and R

Save your data and results as files, to share them or use them in another program.

## Which export to use

- *Word:* your report comes from the Canvas, not from the steps below. See [Compose findings on the Canvas](compose-on-the-canvas.md).
- *Excel, CSV or R:* follow the steps below.
- *One chart or table:* use the buttons above it, such as **PNG** or **CSV**.
- *The whole project, for another computer or a colleague:* see [Move a project to another computer](move-a-project.md).

## Steps

1. Select ![](icons/export.svg) **Export** at the top right of any page in the project.
2. If the window says **Blind mode is on**, the files hold only your own coding. To include your colleagues', select **Colleagues hidden**, then **Reveal**.
3. Tick the files you want. All are ticked to start with, except the one for R.
4. Select **Export Selected**. Each choice is saved as its own file.

> [!IMPORTANT]
> These files are not encrypted. They hold people's words, and their names or IDs as the project has them.

## What each file holds

| Choice | What you get |
|---|---|
| **Full Export (Excel)** | one workbook with your coded segments, codebook, memos, notes, quotes and sources; the arrow beside it lists the sheets, so you can leave some out |
| **CSV (segment × code matrix, wide)** | one row for each segment, coded or not, and one column for each code: 1 if it was applied, 0 if not |
| **Codebook (JSON)** | your codes and categories, for use by other software |
| **Datasets Excel (with Data Dictionary)** | one sheet for each dataset, and one that describes every variable |
| **Code Frequencies (CSV)** | how many segments, sources and people have each code |
| **Coded Segments (CSV, long)** | one row for each code that a coder applied, with the segment's text |
| **Code Co-occurrence (CSV)** | how often two codes are on the same segment |
| **Record Matrix (CSV)** | one row for each record, and one column for each mean or score you have worked out in the app; until you have one, only headings |
| **R Data Export (.csv + .R setup script)** | your datasets, with a script that reads them into R |

In the wide CSV, a column such as *code_7* is code number 7 in the codebook.

Two buttons at the top save only the codebook. **Codebook (.mmcodebook)** is for another Mixed Measures project. **REFI-QDA (.qdc)** is for other programs, such as NVivo, ATLAS.ti and MAXQDA.

## Check your results in R

The script also repeats the analyses you saved with **Add to Materials**, so that you or a reviewer can check them.

1. Unzip the file, and keep everything in one folder.
2. Set that folder as R's working directory.
3. Run the script. The first time, it may download two R packages, *readr* and *irr*.

For the example's comparison of *Post_Score* by school, the app and R both give F(8, 101) = 5.91.

---

Related: [Make and save charts](make-charts.md) · [Back up and restore your projects](back-up-and-restore.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
