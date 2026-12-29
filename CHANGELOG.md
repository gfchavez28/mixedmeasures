# Changelog

All notable changes to Mixed Measures are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Version numbers take the MAJOR.MINOR.PATCH form of
[Semantic Versioning](https://semver.org/spec/v2.0.0.html), with meanings set for a
desktop app rather than a programming interface:

- **Major (2.0.0):** a change in what can truthfully be said about the tool. No 1.x
  release will add generative AI; if AI comes, it will be in a 2.x.
- **Minor (1.7.0):** a tested group of new features and changes.
- **Patch (1.6.1):** an urgent fix only (a crash, lost data, a security problem or a
  broken installer), with nothing new added.

Releases before 1.6.0 did not keep to the patch rule: 1.3.1 and 1.5.1–1.5.4 added
features, and 1.3.1, 1.5.2 and 1.5.4–1.5.7 changed existing behaviour.

## [Unreleased]

## [1.10.0] - 2026-12-29

### Upgrade notes

**Your data**

- **Project files (`.mmproject`) are now version 9, and the first start updates your database.**
  This version opens every older file. An earlier version refuses a project file saved by this one
  and cannot open a database this one has opened, so a team that shares files should update
  together. The first start copies your database first, which needs free disk space of about its
  size. It then adds one empty table and two empty columns, and removes two columns that held
  speakers' names. It also corrects what earlier versions left, as the notes below say, puts back
  the quotation marks and dashes of some text documents (#2104) and marks some grouped charts out
  of date (#2029). (#1629)
- **Names you replaced with IDs are removed from your projects.** The first start does it, and an
  older project file or backup loses them when you open it here. It removes or corrects:
  - *Speakers' names from the transcript file*, kept after you typed an ID over them, and the name
    each turn kept after you changed it on the Participants page. No screen showed them, but an
    exported project file held them.
  - *People's names in the project's activity log*, which the Excel export prints as its *Audit
    Trail* sheet, and the words of your memos and notes there. The memos and notes are not changed.
    An entry still says what was done, when and by whom, and one that says a person was deleted or
    withdrawn still says who.
  - *The old name under a quote on a Canvas*, in its snapshots too, and a renamed dataset's old name
    in the names the app gave your saved charts.
  - *A document's file name.* *Download Original* now uses the name the document has in the project,
    and the project no longer keeps the file's.
  - *The place named beside a scratchpad entry.* Where nothing has that name now, it says only
    *Conversations*, for example. An entry you had made into a memo was kept where no screen showed
    it, and is deleted; its memo is not changed.
  - *A speaker with an "&" in the name*, such as *Maria & Sam*, that no turn uses and that isn't
    linked to a participant. Separating joined turns leaves one behind. A pair you typed yourself,
    such as *Dr Lee & Assistant*, goes too if you have deleted its transcript; importing it again
    makes the speaker again.

  (#2052, #2057, #2091, #2094, #2128, #2183, #2185, #2248)
- **Copies made before the update still hold those names.** These are project files, reports, Excel
  exports, backups, and the copy of your database that this update takes, which is in the app's
  backup folder and is not listed in Settings. In the project, the activity log keeps the old words
  of a line or an answer you edited, and old titles, so that a withdrawal can find a person's
  quotes. The *Audit Trail* sheet no longer shows them. (#2093)
- **Check these before you share a project again.** They can still hold a name you replaced:
  - *Joined turns.* One you joined before replacing a name can still say *Maria & Sam*. Changing that
    person's name again corrects it.
  - *The participant table.* Its *Participant ID* column shows the old name until you refresh it once.
  - *Merged or split turns and paragraphs.* The project file keeps their earlier words, so that you
    can undo the change. If you have since taken a name out, choose *Unmerge* or *Rejoin*, correct the
    original, and merge or split it again. Quotes made on the result are deleted by that, and notes
    made on a merged one. (#1370)
  - *Documents.* A project file holds each one as you imported it, with any names in it. (#2161)
  - *Canvases.* A memo keeps its old words, and so do some quotes: one you have deleted, one that a
    split cut in two before you corrected the turn, and one on a merged turn that says its words
    twice. In an older project file, the line under a deleted quote of a document or a survey answer
    can keep the old name of that document or dataset. (#2133, #2159)
  - *Saved charts.* One keeps a dataset's old name if you had also renamed one of its variables. Give
    it a name of your own with *Rename* under *Materials*. On a Canvas, remove the chart and add it
    again. (#2160)
  - *Transcripts imported with IDs typed over names.* If you went back a step during the import, the
    real names may have come back: check the *Participants* page, the interviewers' names in the
    transcripts, and the conversations' own names. (#2222)
- **Quotes on your Canvases are brought up to date with lines you corrected earlier.** Read a finished
  report again before you share it: its quotes may have changed. (#2133)
- **A withdrawal no longer recognises a name you replaced.** A transcript imported later under that
  name, rather than the ID, adds the person again. (#2052)
- **Check some earlier imports.** These could leave something out, or put it in the wrong place,
  without a word. This version reads the files rightly, but does not change what you have already
  imported. Compare with the file:
  - *An Excel file*, imported or appended: records and variables can be missing if another program
    made it, such as a survey tool, and the last columns if they had no heading. (#2118, #2110, #2108)
  - *A file too large to import whole*, where you chose the columns: an Excel file can lack its last
    records. If you went back and chose again, or picked another worksheet, types and value labels can
    be on the wrong variable. (#2181, #2109, #2228)
  - *A Qualtrics or SurveyMonkey file:* the first one or two records can be the file's headings, and
    people may have been made from them. (#1235)
  - *A file you appended* with blank or repeated column headings: one column's answers can be in
    another variable. (#2107)
  - *A `.vtt` or `.srt` file:* words before a colon can be missing from the text, and so can lines
    whose times had no milliseconds. (#1234)
  - *A dataset import in which you went back a step:* it can hold a column you had left out. (#2222)
- **Check ratings you typed on a scale that goes to 10 or more.** Earlier versions saved 1 when you
  typed 10. The 0 then rated the next segment on the Ratings page, or applied a code on a coding page.
  On a scale with a box to type in, Enter with nothing typed saved 0. The app cannot tell these from
  ratings you meant: on the *Ratings* page, choose *Rated* and the code, and look at its 0s and 1s.
  (#2167, #2168)
- **Check neighboring turns or paragraphs that you split and then rejoined.** An earlier version could
  put the codes and notes of one on the other. Nothing in the app shows which codes it moved. If part
  of a turn still stands beside the whole turn, right-click the part and choose *Rejoin* to remove it;
  its codes and notes move to the whole turn. (#2086)

**Your figures and charts**

- **Some stars will be gone.** Three tables now allow for how many tests they hold: a correlation
  matrix and a group comparison (*Quantitative › Relationships & Comparisons*), and a comparison of
  codes where you had ticked only some of them (*Qualitative › Relationships*). No test's own p-value
  has changed, so a p-value you have reported stands. A star you have reported may not: look at the
  table again, and report the adjusted p-value or say that the stars were not adjusted for every test.
  A saved chart shows the new stars, and so does anything you export from now on. Files you have
  already exported do not change. To see the earlier stars of a correlation or a group comparison,
  choose *None* under *Correction*; a comparison of codes has no such choice. (#1607, #1859)
- **If you have quoted a figure from the exported R script, export it again.** It could print or draw
  another figure than the app, or stop part-way. The entries on the R script, at the end of *Fixed*,
  say where.
- **Check the *N* printed on a grouped chart.** With *Chart N* on, a grouped *Quantitative* chart gave
  the size of its largest group, and a grouped bar chart of codes counted the segments in no group too.
  Pictures you exported carry the old number. (#2032, #2169)
- **Some charts on your Canvases change shape.** A chart saved with its default type could be drawn on
  a Canvas as a different chart, most often a table where the Quantitative page drew bars or a
  histogram. The first start gives each one the type the page drew when you saved it, and an older
  project file gets the same when you open it. A chart you have since deleted from *Materials* keeps
  the shape it had on the Canvas. The numbers stay the same, so the change brings no notice. Check any
  text beside it that describes how it looks. (#1823)
- **Charts on your Canvases gain the settings you saved with them.** Confidence intervals, sample
  sizes, a log axis, another order, short names or a variable group's color may appear where the
  Canvas left them out, and in what you export next. A grouped chart also gains a line saying what it
  is grouped by, and how many records are in no group. None of this changes a number, with one
  exception: a variable group saved with *Split by variable* was drawn as the whole group, and now
  shows each variable. (#1967, #1439, #1629)
- **Some charts on your Canvases will say that their figures have changed.** Check the text beside
  each, then select *Mark as reviewed*. A comparison of several variables, or of codes you chose, has
  new adjusted p-values and may lose a star. A variable group saved with *Split by variable* now shows
  its variables. A chart of two surveys grouped by a category they share now counts both. And if a week
  had passed since you last opened a chart, it can say so once though nothing changed. (#1859, #1607,
  #1439, #2029, #2081)
- **A script that reads the exported files may need a change.** In the CSV of a comparison of codes, the
  heading *(Participants who used it)* is now *(Participants with this code)*. A group comparison's CSV
  has a new column, *p (adjusted, Holm)*, which *Sig* now reads. A correlation's CSV has *p values (not
  adjusted)* and *adjusted p values (Holm)*, where it had *p values*. All three can have more lines
  above the table. In the datasets' Excel file, a category rule in effect heads its column with the
  rule's name, where it said *[numeric]*, and the *Grouped Metrics* sheet has a last column, *Note*.
  The R script's data file can have new columns at the end, named *…_answer*. (#1629, #1859, #2089,
  #2163)

### Added

- **Sort, filter and search the records of a dataset.** Point at a heading on the Data page and open its
  arrow, or right-click it, to sort by that variable. A scale sorts in the order of its labels and numbers by
  size. Missing values come after the others, and blanks come last, in both directions. *Filter* lists a
  variable's values as they were typed, each with its number of records, so an odd spelling stands out. Tick
  the ones you want to see. A variable with many numbers has *From* and *to* instead, and one with
  written answers has a box for words in them. The box above the
  records finds words in any variable, a record's ID or a participant's name, and marks the cells that hold
  them. A record you change stays where it is until you press *Update*. None of this changes your analyses or
  exports. (#1627)
- **Each participant has a page.** Select someone on the Participants page and the table becomes a
  column of names, with that person's page beside it. It lists the codes applied to what they said, how
  many turns, document segments or answers each was applied to, and how many people with the same role,
  or how many of everyone, have it. Open a code to read what they said, with a link to each place. Below
  are the codes at least half of those people have and this person doesn't so far, then the person's
  quotes and records. The page's address opens the same person again. While colleagues' work is hidden,
  only your own coding is counted, and the page says so. You can also open it from what you are
  reading: right-click a turn and choose *About* with the person's name, select a name on the Quote
  Board, or choose *Open their page* in a dataset's *Participant* column.
- **You can read who did what in a project, and when.** *Audit Trail*, at the foot of the Overview page,
  lists what was done, a sentence for each act, the newest first, with a link to the thing where the
  app is sure which it was. Many like acts in a
  row are one line that opens. Narrow the list by person, by kind of work or by day. While colleagues'
  work is hidden it lists only what you did. It says what happened, never why, and never the words of
  an edit. A project file carries no record, so an imported project's begins at its import. Coding a
  survey answer is recorded from this version on; before, only ratings and code-set choices were. A few
  acts are not recorded yet: quoting several passages at once, choosing or copying a variable's rule,
  and saving a chart. In the Export dialog, the box *Audit* is now called *Audit Trail*. (#2106)
- **The Ratings page shows the ratings you have given.** It listed only what you had not rated yet. It now
  has three views, *Unrated*, *Rated* and *All*, each with its count, a menu to choose one code, and a
  search of the words you coded. *Unrated* still goes through what is waiting one at a time. In the other
  two, select an entry to change its rating or clear it where it is listed, or to open it in its source.
  The page also marks ratings that need a second look: a group of segments holding two of your numbers,
  or a merged copy of your own coding that had another number. It counts the ratings it cannot list
  because their code is inactive or has lost its scale. It still shows only your own ratings. (#1949)
- **Search finds people, datasets and variables.** Ctrl+K (⌘K on a Mac) now finds a participant by
  name, ID or role, a dataset by its name, and a variable by its name, question or code, with the
  closest match first. Selecting a person opens their page, a dataset its data, and a variable its
  settings.
- **The Analysis page has a card for each thing the Analysis menu opens.** *Ratings* and *Import
  codings* were in the menu only. (#1509)
- **The Participants list can be sorted** by name, role, how much each person is linked to, or when
  they were added. (#1166)
- **A memo can be about a person.** *Add memo* on their page writes one. It is listed with your other
  memos, found by Search, and included in the Excel export and in project files. Withdrawing the person
  deletes it, with any copy of it on a Canvas. Deleting only their record keeps it, among the project's
  own memos.
- **You can compare people by the codes applied to them.** Do people who talked about something also
  score differently? Select a code in the Codebook and choose *Analyze › Compare scores by this
  code*, or right-click the code. If nobody has a value for the code yet, the app asks which sources
  you have finished coding. Then it opens the comparison: the people the code was *Applied* to beside
  those it was *Not applied* to. A person is left blank, not *Not applied*, until all of their
  material is marked as fully coded, even for a code already found, because counting the found ones
  early would overstate how common a code is. If the coding has changed since, the app brings the
  participant table up to date first. While colleagues' work is hidden the command is greyed out,
  unless the table rests on your own coding alone; the Codebook page now has the switch that shows
  their work. The link *View all … segments* is now in the same *Analyze* menu. (#1629, #2077)

- **You can mark a conversation, a document or an open-text question as fully coded.** On the
  three coding pages the progress display is now a button. It shows the count as before, and
  opens a panel where you say you have finished, or go to the next passage without a code. In
  Text Coding each question on screen has its own mark. The mark remembers which codes were in
  the codebook, so if you add a code later, bring one back or merge one in, the button says how
  many codes there are to check. It says so too if records with answers are added to the dataset, or
  if you shorten *What counts as no response* and answers such as *None* begin to count. An answer
  you type into a record that was already there is not noticed, so read that one yourself. Each
  coder has their own marks, and while colleagues' work is hidden nothing is shown of theirs.
  Marks are kept in a project file, including those of someone who applied no code. When two
  copies of a project are merged, the list of coders shows each person's marks beside their
  codings, and someone who brings only marks does not count toward agreement. A mark on a
  question is kept only if both copies hold the same answers, and the merge report says how
  many were not. The report counts marks as it counts codings: those brought in, those that
  updated a person's mark already here, and duplicates skipped. (#1629, #2017, #2038)

- **Several codes can become participant variables at once.** On the participant table, *Add › Code
  variables…* opens a window in three parts: what you have finished coding, which codes to use, and
  what you will get. Each chosen code adds a variable such as *Skepticism (code)*, which says
  *Applied* or *Not applied* for each person, beside one called *Fully coded*. A blank cell says why:
  *not finished*, or *on a joined turn* where the code is only on a turn you joined with someone
  else's (give that turn to the person to count it). A code you have merged into another or
  deactivated holds nobody back; its own column stays until you untick it. Before you save, the
  window says how many people will be filled in and which sources are holding the others back, and
  names any saved chart that would go with a variable you remove. You choose which open-text
  questions count and, with several coders, whether to use the team's coding or one person's. While
  colleagues' work is hidden, the window shows none of their progress. You can compare a survey's
  answers or group a chart by one of these variables, but not recode it. A qualitative comparison
  grouped by one leaves that code out, and says so, since everyone in one group would have it and
  nobody in the other; a code linked to it when two copies of a project were merged is left out too.
  (#1629, #1607, #2164)

- **A survey can be compared by what people said.** On *Quantitative › Relationships &
  Comparisons*, *Compare By* now lists the participant table's variables for any dataset whose
  records are linked to participants. Each record takes its participant's answer. Records that are
  not linked, or whose participant has no answer yet, are left out, and the page, every exported
  picture and file, a Canvas and the R script say how many and why. With *Compare By* chosen and no
  variable yet, the page lists the scores it can compare, by dataset, with the size of the groups,
  and says why the other datasets cannot be compared. (#1629)

- **A chart can be grouped by the participant table's variables too.** *Group by*, on *Quantitative ›
  Descriptives*, lists them for one survey, for variables of several surveys side by side, and for a
  variable group covering surveys of different people. The chart says how many records are left out
  and why; when nobody is in a group yet, that sentence stands in place of the chart. The Excel export
  of the datasets says so in a *Note* column. (#1629)

- **On the *Quantitative* page, *Compare By* and *Group by* list yes/no and rating variables.** They
  offered only demographic and nominal ones, and nothing said the others were missing. The menus are
  now grouped by dataset, with a search box once the list is long; a dataset that cannot group what
  you have chosen is listed last, with the reason. (#2026)

- **A grouped chart says what it is grouped by.** A line such as *Grouped by School* is above the
  chart, in every exported picture, on a Canvas and under its exported tables, and the name suggested
  for a saved chart includes it. Before, the picture named the groups and not the variable, and two
  charts of one variable grouped by two different ones were saved under one name. A histogram does not
  say it, since it draws every group as one. (#1629)

- **A comparison says which groupings you have tried.** Under a comparison of survey variables, and
  under a comparison of codes, one line now names every grouping you have compared by since you
  opened the app, in order, and marks the one on screen: *"In this visit you have compared 4
  variables by 3 groupings: Teacher_ID; School × Teacher_ID; School (shown here)."* For survey
  variables it also counts the ones compared in the visit, so narrowing the list after looking is
  said as well. It corrects nothing; it is there so a star found on the fourth try is not presented as
  the only look. Each person has their own list for each project, kept until the app closes. A chart
  you save from now on keeps the line as it stood (*"Made in a visit that compared …"*), on a Canvas
  and in its exports. So does each comparison's CSV, on a line above the table, and the R script, in a
  comment under each comparison of survey variables saved with it. Groups left out with *Exclude
  Groups* are now named under the result and in every exported picture. (#1607)

- **A qualitative comparison can be grouped by any categorical variable of your datasets, not
  only by a demographic.** On *Qualitative › Relationships › Comparisons*, *Compare By* now
  lists, under each dataset's name, every ordinal, nominal and binary variable of a dataset
  whose records are linked to participants — a survey item, a recoded "gain group", a contract
  type — beside the participant attributes it offered before (role and the demographics,
  unchanged). The groups are the participants linked to that dataset's records, by their
  answer; the comparison says how many have no answer. The
  Descriptives bar chart's *Group by* offers the same list and keeps the same choice. A long
  list gets a search box. A continuous variable is not cut into groups here: *Band a continuous
  variable…* lists them as links, each opening its Variables view, where a range recode saved
  as a new variable makes named groups that then appear in the list. A chart grouped this way keeps
  its grouping when saved, on a Canvas and in its exports, and a project file carries it.
  Before, a project with no demographic variable had nothing to compare by, not even *Role*. *Role*
  is still listed only once the project has a demographic variable. (#1357)

- **You can give a turn to a new speaker.** A turn's list of speakers now ends with *New speaker…*.
  Type a name or an ID, and mark them as the facilitator if they are. A new name also adds a
  participant; the ID of someone already on the Participants page links the speaker to them. Before,
  the list held only speakers the project already had, so a first transcript without names left
  nobody to choose. If the name or ID belonged to someone who withdrew, the app asks first. Undo
  gives the turn back to its earlier speaker; the new one stays in the list. (#2053)

- **You can rename a code.** Choose *Rename…* in the Codes panel's *Options* or by right-clicking the
  code in the Codebook, or select the pencil beside its name there or in the codebook side panel. (On
  Text Coding, use the side panel.) Everything coded with it stays coded. If the participant table has
  columns about the code, their headings change with it, except one you have renamed yourself or one a
  computed variable uses. A
  copy of the project sent out before the change still merges: the code keeps the name it has in the
  project you merge into. (#1774, #924)

- **You can delete a code nothing uses.** *Delete…* is offered in the same places while the code has
  not been applied. If it is used in some other way, by a memo, a code set, a linked code, a saved
  chart, a Canvas or the participant table, the app says which and keeps it; you can still
  deactivate it. (#2061)

- **There is a user guide.** Short pages, one task each, from importing transcripts and surveys to
  coding as a team, building a joint display and exporting. Each gives the steps with the names you
  see on the screen, says what the result means, and names the version it was checked on. A
  glossary explains the words the app uses. It is on Mixed Measures' GitHub page, in the `guide` folder.

### Changed

- **The arrow in a dataset's heading opens a menu.** It used to open the variable's name, label and type,
  which are the menu's *Edit name, label and type…* now. A click on the heading still opens them. (#1627)
- **A Qualtrics column is named by its question.** The import took *Q1* as the name. It now takes the
  question's words from the file and keeps *Q1* as the variable's code. (#1235)

- **Appending a file no longer asks for its encoding.** The *File Encoding* list is gone; the app works
  it out. (#1233)

- **The Participants list starts in order of name.** It was in order of ID, so a list showing names
  looked unsorted. Numbers in a name count as numbers: *P2* comes before *P10*. Its search is now in
  the row with the heading, and *Back to Overview* is gone; the *Overview* tab is above. (#1166)

- **In Search, *Datasets* replaces the *Text* box.** It covers a dataset's name, its variables and its
  written answers. To search the answers alone, type `text:` before the word.

- **Enter in the Codes panel applies the code it finds.** With *Skepticism* listed, typing *Skept*
  and pressing Enter made a second code called *Skept*, applied to nothing. Enter now applies the
  code named under the box, and makes a new one only when no code matches; beside a match, *Create
  “Skept”* is one press away. A code that is already applied stays applied. The *Add code* list on a
  passage works the same way. Tab no longer creates a code; it moves to the next control. (#2061)

- **The participant table's words now fit its rating scores and its code variables alike.** A
  column's menu item *Refresh scores* is now *Refresh the table*. While colleagues' work is
  hidden, the notes in the app and in its files call these columns *worked out from coding*,
  where they said *rating columns*, *rating scores* or *participant scores*. What is hidden has not
  changed. (#1629)

- **A code is *applied* to a person, where the app said they *used* it.** The qualitative comparison,
  its notes and files, and a joint display's list of cases and the rule that picks them, now say it as
  the new variables do: *applied* or *not applied*. This changes no number. In the comparison's CSV, a
  heading changes with it: see the upgrade notes. (#1629)

- **In a qualitative comparison, choosing fewer codes no longer makes a star easier to get.** The
  p-values are adjusted for the number of codes tested. Before, that meant the codes you had
  ticked, so ticking only the most promising code after seeing the results could give it a star.
  Now it is every active code that could be tested, and ticking only chooses which rows you see;
  the note under the table and the CSV say both numbers, as in *30 codes tested, 3 shown*. With no
  code ticked, nothing changes. No unadjusted p-value changes either. A saved chart of chosen codes
  can lose a star; on a Canvas it says that its figures changed, and that this update is why.
  (#1607)

- **A correlation matrix's stars now allow for how many pairs were tested.** Ten variables make
  45 pairs, and with no real relationship among them about nine such tables in ten would still
  show a star. Stars now read a p-value adjusted for the number of pairs (Holm's method, R's own
  default for a set of tests), so some stars will be gone, also when you open a saved chart. No
  pair's own p-value has changed: hover a cell to see both, or export the CSV. The *r (p)* format
  shows the adjusted one. A new *Correction* setting offers *Holm* or *None*; it replaces the
  *Bonferroni adjustment* box, and a chart saved with that box ticked keeps Bonferroni, now
  counting only the pairs that could be tested. A line under the table says which correction was
  used and over how many pairs. (#1859)

- **A group comparison's stars now allow for how many variables were tested.** Comparing twenty
  unrelated variables with no real difference in any of them would still show a star about two times in
  three. Beside each variable's own p-value, which has not changed, there is now one adjusted for
  the number of variables (Holm's method), and the stars read that one, so some stars will be gone,
  also when you open a saved chart; on a Canvas, such a chart says that its figures changed and
  that this update is why. The page, a Canvas, every exported picture and file, and the R script
  all show both numbers and name the method. The *Correction* setting, *Holm* or *None*, is shared
  with the correlations. Tukey's pairs are adjusted within their own variable, as before, stay open
  under a variable that has lost its star, and now say so. The yellow *Consider Bonferroni-adjusted
  threshold* line is gone. (#1859)

- **A variable group that covers two datasets of the same people is not compared, or charted, by a
  variable of the participant table.** Each person would count twice. Where the group held the
  participant table's own variables and a survey's, the survey's records used to be dropped without a
  word; now the comparison or the chart gives the reason in place of a number. (#1629)

- **A comparison of codes no longer tells you how to read its stars.** The sentence *"These tests
  are exploratory and describe the participants studied; a code without a star is not evidence that
  the groups do not differ"* is gone. The note still says when no code can reach significance at
  these group sizes, which a reader cannot see for themselves. (#1607)

### Fixed

- **The line under a quote on a Canvas follows its source's name.** When you renamed a conversation, a
  document, an observation, a dataset or a variable, its quotes kept the old name: on the Canvas, in its
  snapshots, in every exported report and in the project file. They now change with it, and so does a
  Canvas that is open. (#2128)
- **A quote on a Canvas changes when you correct its line.** After you corrected a turn, a document's
  text, a clip's label or an answer, the Canvas and its reports kept the old words and said nothing. The
  quote now follows, in snapshots too, so a name you take out of a transcript leaves the report. Some
  keep their words on the Canvas: a quote you have deleted; one that a split cut in two before you
  corrected the turn, a quote of the whole turn included; and one on a merged turn that says its words
  twice. (#2133)
- **A note shows what its turn says now.** After you merged or split a turn and then corrected it, the
  words beside a note on it were still the old ones, with any name you had taken out: on *Memos & Notes*,
  in Search, in the notes lists of a document and a recording, and on the Excel export's *Notes* sheet.
  (#2184)
- **A note takes you to the turn that shows its words.** After you merged the turn, paragraph or clip a
  note was on, opening the note selected nothing, and most pages told you to undo the merge. That would
  bring back a name you had taken out since. *Memos & Notes* and the lists on the coding pages now open
  the merged one, and so does Search for a recording's note; for a transcript's or a document's, Search
  still opens the start. In a recording's list, such a note has its clip's time again. (#2242, #1843)
- **No variable disappears from *Variable Groups*.** The variables of a deleted group, and one of a pair
  that could not be added together, were on no list and could not be grouped again. They are now under
  *Unassigned*, in older projects too. Deleting a group keeps the links between its variables. (#2129)
- ***Suggest Groups* works in a project with no groups, and a suggested pair can be accepted.** The first
  showed nothing, and accepting a pair from two datasets always failed. A suggestion the app could not
  pair, marked *Pair manually*, could never be accepted, and made *Accept all* refuse the others too. It
  now says how to group its variables yourself, and the others are accepted without it. (#2130, #2131,
  #2192)
- **Adding variables to a group keeps your order, and *Undo* takes them out again.** Variables added
  together were stored in a random order, which a chart split by item shows. *Undo* left them in the group,
  and undoing a pair emptied its row. If a refused variable stops the rest, the message says so and nothing
  is added. (#2146, #2156, #2157)
- **Two buttons on *Variable Groups* now lead somewhere.** *Add…* offers a new group when there is none, and
  *Add variable row* moves to the variables you can add. A group made by dragging a variable no longer
  offers that variable to the next new group. (#2147, #2158)
- **A category rule no longer blanks the values you leave alone.** To correct one misspelled school you had
  to type every school's name, or the rest became blank in the new variable. A value with an empty box now
  keeps its own words, in rules you have already saved too. A variable you made from such a rule still has
  its blanks: make it again from the rule. (#2125)
- **A long drop-down list scrolls.** A list longer than the window ran off its edge, and the choices below
  could be reached only from the keyboard. (#2132)
- **An Excel file made by another program no longer loses columns and records.** A sheet carries a note of
  its own size, and some programs write it too small. The import, and the append, stopped there and did not
  say that anything was left out. They now read the whole sheet. (#2118)
- **The datasets workbook shows the groups of a rule that is in effect.** In the Excel file that the Export
  dialog calls *Datasets Excel*, a rule in effect that sorts values into groups had an empty column headed
  *[numeric]*. The column now holds the groups, and its heading has the rule's name, as for any other
  rule: *School [Region]*, not *School [numeric]*. (#2089)
- **The datasets workbook keeps the values a category rule leaves alone.** After one misspelled school
  was corrected, every other school was blank in the rule's column of the Excel file. They keep their
  own words there too, as in the app. (#2172)
- **Refreshing the participant table counts only people who are waiting for a rating.** The message also
  counted people whose codes have no rating scale, and people whose ratings were left out because coders
  disagreed. (#2120)
- **Going from a long dataset to a shorter one no longer shows the shorter one as empty.** From a later
  page of one dataset, the top bar's *Datasets* menu could open another with *No records yet* over it, and
  its column widths were replaced by the first one's. (#2114, #2115)
- **Keys typed in *Go to #* stay there.** With a cell of a variable you made selected, Enter opened that
  cell for editing as well, and Ctrl+Z took back your last change to the dataset. (#2123)
- **Choosing the same search result twice goes to its record both times.** The second time, nothing
  happened. (#2124)
- **A cell that could not be saved says so.** The old value came back without a word, and what you had typed
  was gone. A message now holds your words until you press *Try again* or close it. (#2225)
- **Rating a group of segments no longer replaces a rating you had given.** Where one segment of a
  group had your rating and another did not, the Ratings page showed the second one as unrated, and
  rating it replaced the first rating without saying so. A group now counts as rated when any of its
  segments has your rating. A group that is waiting shows the words of all its segments. (#2112)

- **The Ratings page keeps your ratings and your place.** Pressing Esc or *Skip* on a segment you had
  just rated made the page show it as unrated, though the rating was saved. Pressing a second key, or
  choosing another code, while a rating was saving could skip a segment. (#1481)

- **Switching coder on the Ratings page shows the new coder's segments.** It went on showing the
  previous coder's list. (#1693)

- **The Ratings page shows a long segment whole.** It stopped after 400 characters and did not say there
  was more. The scale now stays in view while you scroll through a long one. (#2116)

- **The rating scale says what Esc does.** Over a rating you had already given, it said that Esc would
  leave the segment unrated. Esc keeps the rating, and the scale now says so. (#2113)

- **A CSV saved the usual way from Excel on Windows now imports.** With an accent or a curly
  apostrophe in it, the dataset and transcript imports refused the file and did not say what to do.
  Every import that takes a text file now reads Windows text and UTF-16 as well as UTF-8. Where the
  app had to guess, it shows a few words from the file, so you can check the letters before you
  import. With several text documents at once, only the first one's are shown before; the others' are on
  the *Results* step. (#1233, #1494)

- **A Qualtrics or SurveyMonkey file no longer adds people who do not exist.** Under the column names,
  these files have one or two more rows of headings. They came in as records: 40 people became 41 or
  42, an age became text, and linking the records made participants out of the headings. The import and
  append pages now leave those rows out and say which, and a box puts them back. If you removed the
  file's ID and date columns first, the app may not recognise the rows: check the first records. A
  dataset you have already imported is not changed: delete those records in its *Data* view and the
  people made from them on the *Participants* page, and set the type of any variable that came in as
  text. (#1235)

- **Appending a file with blank or repeated column headings no longer stores answers under another
  question.** The first blank column went into the dataset's last variable without a name, and the first
  of two columns with one heading into the last variable of that name. A blank heading now matches
  nothing, and the page lists it; repeated ones are matched in order. (#2107)

- **A SurveyMonkey Excel file keeps all of its last question's columns.** Only the first was imported.
  (#2108)

- **An Excel column with no heading is imported.** If it was the last one, its answers were left out
  without a word. A note typed beside your table now arrives as a column too: to leave it out, tick the
  box of the row without a name under *Skip Columns*. (#2110, #2119)

- **Importing chosen columns of an Excel file keeps every record.** For a file too large to import whole,
  you choose its columns. The records at the end that were blank in all of those columns were left out
  without a word: 60 of 100, where the first step said 100. A rate over all records was then too high.
  (#2181)

- **An Excel file with a chart on a tab of its own can be imported.** If the chart was the first tab,
  nothing in the file could be. The list of worksheets no longer offers a chart. (#2182)

- **Picking another worksheet starts from all of its columns.** If you had chosen columns for a very
  large worksheet, the next one was imported with that choice, so the types landed on the wrong
  columns. (#2109)

- **Value labels stay with their variable when you change your choice of columns.** In a file too large to
  import whole, labels you had typed for one variable could be stored on another once you went back and
  chose other columns, and the records could be linked by another ID column. (#2228)

- **Going back a step in a dataset import keeps what you chose.** The types you had set returned to the
  suggested ones, and a column you had left out was imported after all. In a file too large to import
  whole, the types and the columns you left out still start again. (#2222)

- **A text document saved as Windows text keeps its quotation marks and dashes.** They came in as
  characters you could not see. (#1233)

- **Text documents you have already imported get theirs back.** The app corrects them the first time it
  starts, with their quotes on a Canvas, and does the same for an older backup or project file you open.
  An ellipsis at the end of a paragraph does not come back: import the file again if you need it. Notes
  and memos you pasted the text into are not changed. (#2104)

- **Search does what you type.** `text:` and `canvas:` before a word searched for those letters instead
  of that kind. Leaving two kinds out, as in *training -memos -notes*, left out only the first. In a
  small window, the box you type in stood above the window's top edge. A long *Show all* list now says
  when it holds only the first results. (#2102, #1194)
- **Renaming a participant keeps what you typed until it is saved.** If the ID belonged to someone who
  withdrew and you chose *Cancel*, or another participant already had it, the box closed and your text
  was lost. It now stays open. After a rename, the keyboard is back on *Edit* instead of at the top of
  the page. (#1401)
- **On the Quote Board, Enter presses the button you are on.** With the keyboard on a card's *Copy
  quote* or *Remove quote*, Enter opened the quote's source instead. (#2097)
- **You can put your quotes in order from the keyboard.** On the Quote Board in *Custom* order, Tab to a
  card's handle, press Space, move the card with the arrow keys, and press Space again. In every other
  order, a screen reader said that each button on a card was unavailable, though all of them worked. (#2269)
- **On the Ratings page, a screen reader reads out the passage you are rating.** It named only the code
  and its scale. (#2270)
- **Buttons that repeat say which one they are.** To a screen reader, *Move up*, *Deactivate code* and *No
  description* sounded alike on every row of the Codebook side panel, and so did *Remove from canvas* and
  *Add tag* on everything on a Canvas. Each now names its code or its chart, quote or memo, and *Show
  all* in Search says all of what. (#2271, #2268)
- **Three things that needed a mouse work from the keyboard.** You can write a code's description in the
  Codebook page's panel, open a code from the table under *Comparisons* or the *Summary Table*, and open
  the right-click menu of the Codebook's tree with the menu key or Shift+F10. (#2272)
- **After *Undo* or *Try again* in a message, the keyboard is back where it was.** If another message was
  still showing, it went to the top of the page. When that one closed, the keyboard moved once more, away
  from whatever you were typing in. (#2273)
- **A description you are typing stays with its code.** In the Codebook page's panel, your words stayed in
  the box when you chose another code, and *Save* wrote them over that code's description. Each code now
  shows its own, and words you have not saved are there when you come back to their code, until you leave
  the page. The rating-scale window also closes if *Back* takes you to another code. (#2274)
- **The right-click menus of turns and clips fit a small window.** On a turn with a quoted phrase, and on
  a clip, the last items, such as *Copy as Quote* and *Delete Clip*, were below the edge with no way to
  scroll to them. The menus now scroll. (#2098, #2234)
- **A name you replace, or a person you delete, is gone from every page at once.** The Quote Board
  could show the old name, and a dataset's *Participant* column a person you had deleted, for up to a
  minute. So could *Memos & Notes*, the passages of a code and a joint display, and every page that
  names a conversation, document, observation or dataset you had renamed. (#2099, #2199)
- **Undoing a split undoes only that split.** If you split two neighboring turns or paragraphs and then
  pressed Ctrl+Z once, or chose *Rejoin* on either, both splits were undone. The codes and notes of one
  moved onto the other, quotes made on its parts were deleted, and nothing said so. Now the other split
  keeps its work. Undoing a split that you made across several turns also puts each turn's codes and
  notes back on that turn; they went to the first one, and the notes of a split you made before this
  update still do. *Rejoin* now stops, and says what to undo first, if another part has since been merged
  or split again; it used to show the same words twice. (#2086)
- **The *Unmerge* and *Rejoin* windows say what is kept and what is deleted.** Both said that your codes
  would be lost, and *Rejoin*'s that your notes would. They are kept, but for notes made on a merged turn or
  paragraph. Neither window said that quotes made on the merged one, or on the parts, are deleted, and that
  a change to the text is lost. (#1370)
- **A project with recordings exports in seconds.** Its file was sent in very small pieces: 12 MB took 22
  seconds, and a project with several hundred MB could not be exported with its recordings at all, because
  the app stops waiting after 15 minutes. The Excel and R exports are sent the new way too. (#2283)
- **Overwriting a project from a file keeps its history.** If you had deleted a newer project before, such
  as a copy made with *Duplicate*, the next start of the app could remove everything the project's *Audit
  Trail* held from before that. A history already lost cannot be brought back. (#1475)
- **A comparison no longer shows another chart's title.** One saved from *Relationships & Comparisons* also
  took the title, subtitle and footnote of the *Descriptives* chart you had open before it. That page does
  not show them, but a Canvas and its reports did. Comparisons already saved no longer show them either. (#2189)
- **A chart on a Canvas keeps the settings you saved with it.** The Canvas, and what you exported from
  it, dropped a *Descriptives* chart's sample sizes, log axis, line style and line overlay, a bar's or a
  line's confidence intervals, the order of its variables and groups, short names, a variable group's
  color and the colors you chose for a stacked bar's answers. A variable group saved with *Split by
  variable* was drawn as one pooled figure. The Canvas now draws a Descriptives chart as the
  Quantitative page does, and the tables in Markdown, HTML and Word follow the same order, names and
  hidden answers, and show counts where the chart does. (#1967, #1442, #1439, #2033, #1489)

- **A saved chart is the type you saw.** A chart saved with its default type could be drawn on a Canvas
  as a different chart (often a table), and a chart whose chosen type stopped being available — a
  *Stacked Bar*, then a grouping — was saved as that type although the page had switched to a
  horizontal bar, so the Canvas, its Word export and the R script drew a stacked bar. A chart is now
  saved as the type the page draws. Charts saved before with their default type are corrected too: see
  the upgrade note. One saved as a type the page had stopped drawing keeps that type, because nothing
  in the project says it is wrong; opening it from *Materials* and adding it again saves a corrected
  copy, to put on the Canvas in the old one's place. (#1823)

- **A saved chart opens as you saved it.** Opened from *Materials*, a chart showed the groups you had
  hidden, and adding it again saved it without them. Opened while another chart was on screen, a
  cross-tab could lose its second variable, and a chart grouped by a variable could lose the grouping and
  draw everyone. And when its page was loaded again (a reload or Back in a browser, *Reload this page*
  after a crash in the desktop app), the answers a share counts, hidden groups, titles, order and
  formatting returned to their defaults, so other percentages could stand under the same name. They now
  come back as saved, and so do a saved *Qualitative* analysis's title and formatting. (#2187, #2188,
  #2227)

- **The name the app gives a saved chart follows its dataset.** After you renamed a dataset, a chart
  saved as *Mean · Pay records: Pay* kept the old name over axes that said the new one: on the
  *Quantitative* page, on a Canvas and in its reports, and in the R script. The names of that page's
  charts now change with the dataset, and with a variable you rename, in a Canvas's snapshots too.
  A name you typed yourself stays. (#2248)

- **An imported project no longer says that its charts have changed.** In a project you imported or
  duplicated, almost every chart on a Canvas said *The figures have changed*, though nothing had. Now
  a chart in the copy says so when its data change there, or when an update has changed how that kind of
  chart is worked out. If the data behind a chart had changed in the original and you had not reviewed
  it, the copy does not repeat that notice. Projects you imported before keep their notices
  until you select *Mark as reviewed* on each. (#2068)

- **A canvas or saved chart you leave for a week comes back as you left it.** A week after a chart was
  last opened, the app cleared the calculations behind it, and made them again as if they were new. So
  most quantitative charts on a Canvas said *The figures have changed* when nothing had, and a chart saved
  in a *Custom* order lost that order, or put other variables in those places. Now the app clears only
  the stored numbers and works them out again when you open the chart. An order that was already lost is
  not restored, and a canvas whose calculations were already cleared shows the notice one last time;
  select *Mark as reviewed* on each chart. (#2071, #2081)

- **A saved chart can be renamed in the desktop app.** *Rename*, in its menu under *Materials*, did nothing
  there, on the *Quantitative* and the *Qualitative* page alike, and said nothing. It now opens a window.
  Leave the name empty to go back to the one the app gives. (#2282)

- **Removing a joint display from a Canvas can be undone.** A message offers *Undo* for 20 seconds.
  Before, one press deleted it with the quotes, fits and conclusions written in it, and nothing said
  so. (#2075)

- **Selecting a name in a list opens it.** On the datasets list nothing happened; on the projects,
  conversations and documents lists the whole app loaded again. To rename, right-click and choose
  *Rename*; double-clicking a dataset's name no longer does it. (#2074)

- **Applying a category rule no longer promises that charts will use its groups.** They keep the
  original answers. To chart or compare by the groups, use *Create as new variable*. (#2085)

- **The Help panel opens the example project.** It sent you to the website for it. (#1868)

- **A merge's Review step no longer counts a withdrawn person's memos.** A memo on the record of someone
  who withdrew was counted among the memos the merge would add, though the merge leaves it out. A memo on
  a saved chart or a Canvas is still counted, and still left out. (#1486)

- **A chart exported from a Canvas is drawn in full.** If you exported while a chart in the same section
  showed a notice, such as *The figures have changed*, the picture could catch a chart still being
  drawn: a saturation curve whose line stopped partway, or bars shorter than their values. The numbers
  printed were right. This affected HTML, PDF and Word. (#2082)

- **A frozen codebook warns you wherever you add a code.** Only the Codebook page and the codebook
  side panel did. On the coding pages, in the *Add code* list on a passage, and when importing a
  codebook, a code was added to a frozen codebook without a word. (#1213)

- **Holding Ctrl (⌘ on a Mac) adds to the code you had selected.** On the Codebook page, selecting one
  code and then a second with Ctrl showed both as selected, but only the second counted, so *Merge*
  was not offered. From the keyboard, Ctrl+Space now adds the code you are on. (#1524)

- **Merging an older copy follows the codes you have merged since.** If you merged *Faith* into *Trust* and
  a colleague's copy still had both, their *Faith* codings landed on the inactive *Faith*, where nothing
  counts them. They now go to *Trust*, and the merge report counts *Faith* under *Codes folded in*. If you
  merged *Faith* before you imported the project here, the app does not know of it. Codings an earlier merge
  left on an inactive code stay there; reactivate the code and merge it again to move them. (#2176)

- **An ID typed over a speaker's name replaces it.** The project kept the name from the
  transcript file beside the ID, and an exported project file carried it. The app now keeps only
  what you typed, and *Map Speakers* says so, and that names spoken in the text stay. See the
  upgrade note for projects and files made earlier. (#2052)

- **An ID typed over a name stays when you go back a step in an import.** With several transcripts, going
  back from *Map Speakers* and on again put the real names back in every file but the first. Their panels
  were closed, so nothing showed it, and the import stored the names. Going back to the first step did it
  to the first file too, or to the only one. See the upgrade notes for what to check. (#2222)

- **The Excel export's *Audit Trail* no longer shows a name you replaced with an ID.** Adding or
  editing a participant, or changing a speaker's role, wrote the person's name in the project's
  activity log. The log now says which details changed, not what a name was. (#2091)

- **The *Audit Trail* says what you edited, not the words.** When you took a name out of a line, an
  answer or a clip's label, the sheet showed the old wording beside the new. It now says that the
  text was edited, by whom and when. The name of a source or a recording's file is shown only while
  it is still in use, or in the entry that says the source was deleted. An entry that leaves
  something out says so. (#2093)

- **A memo or note you delete is gone from the *Audit Trail* too.** Every edit put its whole text in
  the project's activity log, where it stayed after you deleted the memo for good. The log now says
  which memo or note was changed, and nothing it said. (#2094)

- **The *Audit Trail* says when an observation was edited.** Renaming one, or changing its
  description, left no entry. The entry gives the new name, or says that the description changed.
  (#2105)

- **Changing a person's name reaches the turns they share.** After two people's turns were
  joined, the joined speaker (*Maria & Sam*) kept the old name in the transcript, in search and
  in every export when Maria's name was changed on the Participants page. (#1376)

- **Changing a person's ID changes it in the participant table too.** Their record kept the old
  ID, in the Data view and in every export, until somebody refreshed the table. (#2055)

- **A joined speaker that no turn uses is removed.** Separating joined turns left *Maria & Sam* in
  the list of speakers a turn can be given to, and in the project file. It now goes the next time
  you open the app. (#2057)

- **A withdrawal no longer renames other people.** If you had joined two people's turns and then
  set the joined turn to another speaker, removing one of the two renamed that speaker on every
  turn of theirs: all of Kai's turns, or the interviewer's, read *Withdrawn participant 1 & Sam*.
  Their words stayed as they were. A project where this happened still shows the wrong name. For
  a participant, change their name on the Participants page and change it back. If that does not help,
  or for an interviewer, whom the app cannot rename, the backup made before the withdrawal has the name.
  (#2056, #2058)

- **A transcript without speaker names is divided into turns.** A `.vtt` or `.srt` file that names
  nobody became one long turn, and one of about two hours or more could be refused with a sentence about
  quotation marks. Now a question starts a turn, and what follows it starts another; questions in a row
  stay together. Other speech is divided where a sentence ends, once a turn has about 60 words or after a
  silence of two seconds, and each turn keeps its own start time. The import page says how many turns
  there are. All of them are by *Speaker 1* until you change them, and some may still hold two people.
  Conversations you have already imported do not change. (#1234)

- **Words before a colon are not taken for a name.** *"So basically: we went home."* made a speaker
  called *So basically* and took those words out of the text. Now they count as a name only in a file
  that starts most lines with one, as Zoom's do. Otherwise the words stay in the text, and the import
  page lists them so that you can tick the ones that are names. An observation's clips keep the words
  too. (#1234)

- **Subtitles whose times have no milliseconds are imported.** In a `.vtt` or `.srt` file, a line
  timed `00:01:05 --> 00:01:08` was left out without a word, for a conversation and for an
  observation's clips. A line whose times still cannot be read is now counted in the import's
  warnings, and a file made only of such lines is told so. (#1234)

- **A key pressed in an open menu, panel or window no longer codes the passage behind it.** On a coding
  page with a passage selected, a digit or a shortcut letter went on to the page when the keyboard was
  on a button, a tick box or a menu item, not in a text box: `0` applied a code to the passage. It
  happened in the *Speaker* filter, a code's color and *Options*, a passage's *Add code* list, the
  keyboard shortcuts, the right-click menus, the top bar's menus and *Help*, the *Create code* and
  *Create note* boxes, the scratchpad, and the *Codebook* and *Memos* side panels. A plain key now
  stays in what is open. Escape still closes it, and Ctrl+Z still undoes. (#2016, #2042, #2223)

- **The scratchpad keeps everything you type.** *Quick jot* kept only the first character of a
  thought: after it, the cursor went back to the top bar's *Jot a thought* button, so the rest
  was lost, and on a coding page with a passage selected a digit typed next applied or removed a
  code on that passage. The whole thought now stays in the box, and the cursor with it. (#2046)

- **A comparison by two groupings is named for both.** Compared by *School* with a *Secondary
  Grouping* of *Teacher_ID*, the result was titled *Group Comparison: School*, and its pictures and
  CSV were named for *School* alone, though every group named both. They now say *School ×
  Teacher_ID*. (#2041)

- **A result says when the participant table it uses is out of date.** After more coding, a
  comparison, correlation, chart or cross-tab that used a rating score showed the numbers from the
  table's last refresh, and only the Data view said it was out of date. Each of these, and a
  qualitative comparison grouped by such a variable, now says so above the result, with a button that
  refreshes the table. A Canvas, an exported picture and the exported files do not say it yet, so
  refresh before you export. (#2036, #2039)

- **A project file keeps every person it names, not only the people who coded.** A chart saved
  while blind mode was on, a joint display's meta-inference and a display's drift check all
  name a person. In an exported, duplicated or imported copy, a person who had applied no code
  was lost: the meta-inference said *"A coder not on this install"*, the drift check stopped
  warning, and a chart filtered to that person showed every coder's coding instead. A merge
  still brings in only codings and marks, so it adds no one else. When you import a copy,
  *Which of these people is you?* lists these people too, so someone who applied no code can
  choose themselves rather than arrive as a second person. Copies made by an earlier version
  are not repaired. (#2037)

- **A grouped chart's *Chart N* counts everyone it draws.** It printed the size of its largest group:
  a chart of 120 students by gender said *N = 59*, with a footnote saying, wrongly, that some had no
  value. A histogram with a *Group by* could count only the people in no group. Exported pictures
  carried the same number, so check any you have used. In a Canvas's exported files, the *N* column of a
  dumbbell chart's table had the first group's size, and is right too. There, the notice *The figures
  have changed* could quote the number of people in no group; it now quotes the chart's own. A chart of a
  variable group now says how many records its values came from. (#2032, #1440, #1441)

- **A grouped chart with nobody in a group is no longer drawn for everyone.** When no record had an
  answer to group by, the chart showed everyone's numbers as if it were ungrouped, or an empty axis,
  and said nothing. It now says why there is nothing to draw, on a Canvas and in its files too. When
  everyone was in one group, the bar had the variable's name; it now has the group's. (#2030)

- **A Word export gives the reason a chart is missing.** It printed *Chart data unavailable* where the
  Markdown, HTML and PDF files gave one, such as a grouping hidden while blind mode is on. A correlation
  or scatter matrix, which a Canvas can't draw, still prints the old words. (#1637, #2069)

- **Adding a second *Group by* with the keyboard keeps your place.** The *Add dimension* button disappeared
  as it was pressed, and the next Tab started again from the top of the page. The same happened when the second
  grouping was set back to *None*. (#2026)

- **A grouping that does not fit a new selection is no longer dropped without a word.** Charting a
  variable group that covers two datasets removed a grouping by one dataset's own variable in
  silence, and the line that should have said so could vanish at once. (#2026)

- **While colleagues' work is hidden, a chart made only from it says so.** A saved chart of rating scores
  opened as *No computed results yet*, with a button that changed nothing, or as an empty frame on a
  Canvas, which could also claim that its figures had changed. (#1615)

- **A chart of two surveys grouped by a category they share now draws both.** For a variable group
  covering two datasets, *Group by* also lists categories such as a school
  that each dataset holds. Unless the second dataset's was marked as a demographic, only the first
  dataset's records were drawn, with no word about the rest: 20 of 40, say. Charts saved with the fault are
  marked out of date when you open this version, and are worked out again when you next look at them; on
  a Canvas they say once that their figures have changed. (#2029)

- **A variable is no longer compared by itself.** Ticking the box beside a dataset's name, which selects
  all its variables, could compare a variable across its own groups. With *Use non-parametric test* on, it
  got a tiny p-value and stars that meant nothing. It is now left out, in the R script too, and the page
  says why. (#2027)

- **A group whose name has a comma can be left out of a comparison.** Ticking a group such as
  *Lee, A* under *Exclude Groups* did nothing: the box would not stay ticked and the group stayed
  in. A chart's *Exclude values* had the same fault with an answer such as *Yes, always*. The comparison's
  CSV now puts semicolons between the groups you left out, where it had commas. (#2023, #2197)

- **A correlation's p-values are now the same on screen, in the CSV and in the R script.** The
  script could leave out a Bonferroni correction you had ticked, or apply one you had not chosen,
  depending on whether the project also held a saved reliability test. It now prints one table for
  each saved correlation, with each pair's own p-value and the adjusted one, and names the method.
  The CSV has a section for each, where one headed *p values* held either. The page no longer
  prints an *adjusted α* beside p-values that were already adjusted. For Spearman correlations
  with no tied values, the script now uses the app's method; R's own default gave another p-value.
  A category with no numbers behind it, such as a school's name, is no longer correlated by the
  script, which used the alphabetical position of each name; the app always left it out. (#2018)

- **One pair of variables that cannot be correlated no longer stops the rest.** If two variables
  shared fewer than three records, or one of them held a single value, exporting the correlation
  CSV failed; with fewer than three shared records the R script could also stop there, leaving
  out everything after it. Both now leave that pair blank and say why. (#2018)

- **The participant table now says it is out of date after changes that moved it in silence.** Merging or
  splitting passages, giving a turn to another speaker, deleting a conversation, a linked document, a
  dataset, a record or a participant, importing a conversation, linking a record to a person in the Data view, adding a participant, and merging a colleague's copy
  all left the table reading as before, with no warning. *Refresh* always gave the right numbers.
  (#1629, #2165)

- **The rating scale closes when you choose another passage.** It stayed
  open, and the next number went to the passage before without a word. When a recording that is playing
  moves on by itself, the scale stays and says which passage it is for. (#2221)

- **After right-click › *Rate “…”*, the number you type is the rating.** It applied the code with that
  number instead. The same happened after *Apply Code* with a code that has a scale. (#2224)

- ***Edit Text* in a paragraph's right-click menu and *Rename Label* in a clip's work.** The first opened
  the text and shut it again at once; the second opened the label, but typing went nowhere. (#2257)

- **Typing 10 on a rating scale rates 10.** The scale saved the 1 as you typed it, and the 0 rated the
  next passage, or applied a code. It now waits: press Enter for 1, or go on typing. Typing -1 saved 1,
  and typing 50 on a scale by tens saved 0; both are right now. On a scale by halves, choose 2.5 with the
  mouse or the arrow keys: typing it still saves 2, and the 5 goes to the next passage. (#2168, #2213)

- **Pressing Enter in an empty rating box no longer saves 0.** A scale with more than 21 points, such as
  0 to 100, has a box instead of buttons. (#2167)

- **A grouped qualitative bar chart says what it is grouped by,** and how many segments and answers are in
  no group, on the page, on a Canvas and in its exports. Its *Chart N* counted every coded segment, those
  left out included; it now counts the ones drawn. With nothing in a group it drew everybody's bars; it
  now says why there is nothing to draw. The table a Canvas exports with the chart held each source's
  counts, and now holds the groups. (#2169)

- **If you have quoted a figure from the exported R script, export it again.** It could print or draw
  another figure than the app, or stop part-way. The next six entries say where: answers and averages,
  group comparisons, charts that stopped it, single charts, grouped charts, and IDs. Its correlations
  are above, under *A correlation's p-values are now the same*.

- **The R script's shares, averages and tables agree with the app.** For a yes/no, rating or number
  variable the data file holds a number, and the script looked for the word: the share of *Yes* read 0%
  where the app shows 60%, an answer you had left out of an average, such as *999.0*, stayed in it, and
  a cross-tab printed 0 and 1 for *No* and *Yes*. Where the two differ, the file now has a second column
  with the answers, at its end (*passed_answer* for *passed*), and the script reads that one. An answer
  of a category that begins with `=` or `@`, such as *@ana*, was missing from every table and group.
  Under *Metric computation*, a variable group split by item printed one mean of everything (3.09, where
  the app shows 3.03 and 3.15); a scale score kept the answers its chart leaves out (3.01, where the app
  shows 2.56), and had no value if nobody had answered one of its items; and the mean of a category with
  no numbers was worked out from the order of its labels, where the script now says it is not computed.
  Two saved analyses of one variable that leave out different answers, or ask for the share above
  different values, are now both there; the second had only its heading. (#2163, #2171, #1663, #2214)

- **The R script's group comparisons now run the tests the app runs, and no others.** For the same
  saved comparison it could do four things the app does not. A variable whose answers were all
  alike stopped the script, so nothing after it ran, or was given a meaningless p-value. A
  category with no numbers behind it, such as a school's name, was tested by the alphabetical
  position of each name. A question that only two of three groups had been asked got an ANOVA
  where the app runs a t-test. And a comparison by two variables was run by the first one only.
  Each is now done as in the app, or left out and named. (#2022, #1550, #1191)

- **A chart no longer stops the R script.** Nothing after it ran. It stopped at a chart of a variable
  nobody answered; the script now draws the variables that have answers and names the others. It also
  stopped at an average or proportion bar grouped by a variable, when the answers charted are words or
  have labels, such as a rating from *Low* to *High*. (#2170, #2031)

- **The R script's charts draw the app's numbers.** A proportion bar drew the variable's average under
  the title *Mean* (9.75 where the app shows 33.3%). An average bar of a coded variable drew nothing. An
  average bar, a heatmap and a line chart kept the answers the chart leaves out (a heatmap read 58%
  where the app shows 100%). A line chart placed a category with no numbers, such as a school's name, by
  the order of its labels. A bar of a variable group's mean, proportion or answers drew nothing, a
  scale-score bar drew each item's average instead of the score, and a variable group was left out of a
  heatmap, a stacked bar or a line chart without being named. *Chart N* printed the words `N =
  nrow(data)`; an average or proportion bar had no subtitle, footnote or N, and an ungrouped one no
  error bar; and a grouped average bar drew an error bar over two values, where the app draws none. Each
  now draws what the app shows: a proportion in percent, a variable group split by item as a bar for
  each item, and the app's own interval, which for a variable group counts each record once. A saved
  proportion over one variable also matches answers as the app does, ignoring case and surrounding
  spaces. A chart the script cannot draw says so in a comment. (#2043, #2047, #2048, #2049)

- **The R script draws a grouped chart by its groups, or says it cannot.** A saved frequency bar,
  heatmap or stacked bar grouped by a variable was plotted for everyone together under the grouped
  chart's name. An average bar, line or dumbbell grouped by two variables was plotted by the first
  alone, and an average bar or dumbbell also drew the records in no group. A grouped frequency or
  average bar, line or dumbbell now draws the same groups as the app, in its order, with both
  groupings, the chart's excluded answers left out and its hidden groups named. A grouped chart the
  script has no grouped version of is not drawn, and a comment says so. A saved proportion by group, and
  a variable group's frequencies by group, were printed for everyone together with no word; the script
  now says so. A chart grouped by a variable you have since deleted was printed for everyone too; it is
  skipped, with the reason. (#2031, #1178)

- **The R script reads participant IDs as text.** R guessed what kind of value they were, so *1* and
  *1.0* became the same person, and an ID of another shape, such as *P-7* among plain numbers, could
  become blank. No number the script printed was affected, but your own lines joining on the IDs
  could be. (#2025)

### Security

- **A project file cannot put a picture from elsewhere on your computer into a Word report.** The name
  of a Canvas picture could be a path, in a file made to do harm. It is now only ever a picture of that
  project. (#2194, #2209)

- **A recording made to be slow no longer holds up the app.** A small project file could bring one that
  added many seconds to every start, or kept the app from opening. The app now opens first and looks
  for lengths afterwards, and gives up on a file no recording looks like. (#2195)

- **A subtitle file made to do harm no longer freezes the app.** Choosing a `.vtt` or `.srt` file of 200 KB
  made for it stopped the app for about half a minute, and a larger one for much longer. No ordinary file
  does this, and files are read as before. (#2196)

- **Updated a small library the charts depend on** (es-toolkit 1.54.0). A published advisory
  names the version in 1.9.0. The app does not use the faulty function, so it was not exposed.
  No change in how charts look or behave. (#2101)

- **An MP3 with a very large number of tags no longer holds up the app when you attach it.** A file
  of 1.4 MB made to do this kept the app busy for more than 50 seconds. It now takes less than one.
  (#2262)

- **Moved the desktop app to Electron 44.13.3** (from 44.12.1). It carries most of the security fixes
  of Chrome's 8 and 15 December updates, none of them reported as exploited, and fixes two memory
  faults in how MP4 and MOV files are read. No change in how the app behaves. (#2264)

- **Updated the library that reads the app's update information** (js-yaml 4.3.3). A published
  advisory names the version in 1.9.0. The app reads that information only from its own release page,
  so the risk was low. (#2263)

## [1.9.0] - 2026-12-14

### Upgrade notes

- **Coming from 1.8.0 or 1.8.1, the first start makes no change to your database.** There is
  no database update and no data repair this time, and so no copy taken before one. The
  `.mmproject` format stays at version 8.
- **Each start now also reads what the first screen needs before the window opens.** On a
  healthy database nothing changes. A database damaged there, which 1.8.1 opened onto screens
  that would not load, now stops at startup and offers *Restore the newest backup…*. (#1742)
- **A recovery key saved from an earlier version can be imported.** Its file says the key
  cannot be imported yet; 1.9.0 reads the key from it all the same, through *Import recovery
  key…*, so there is no need to save a new one. (#1742)
- **Charts, and charts already on a Canvas, can look different on the same data; no figure
  changes.** On grouped charts, groups past the fourth take new colours, where they repeated
  the first four, and past the eighth a pattern; a line chart's second to fourth lines, dashed
  in 1.8.1, are solid; a frequency chart of one variable under the *Default* palette is one
  colour; a dumbbell with three or more groups, or two with confidence intervals, draws a line
  per group with no legend, and is taller; a diverging stacked bar draws its middle answer as
  one piece across zero, and one saved on a Canvas now draws diverging; a group comparison on a
  Canvas takes its own palette instead of the Descriptives chart's settings; a value that does
  not fit is left off, with a line under the chart saying how many are shown; grouped
  horizontal bar charts are a little taller; a value inside a light bar is black. Exported
  images are drawn in the app's own font, so an image exported again can differ from 1.8.1's,
  and an SVG download is about 0.1 MB larger.
- **Canvas exports gain a line under some Timelines.** A Timeline exported in blind mode, or
  one of the *Machine* layer, now has a line under it saying whose coding it shows, in
  Markdown, HTML, PDF and Word; a Machine-layer Timeline exported in blind mode holds the
  model's coding where 1.8.1's held none. In Word, a table wider than the Canvas is now a
  picture of the whole table, so its text prints smaller. (#1877, #1888, #1899, #1990)
- **The Overview's variable count now includes demographic and *Skip* columns**, as the
  Datasets list does, so on a project with any it reads higher than 1.8.1's, by their number.
  (#1901)
- **A search over survey answers can find more answers than 1.8.1 did** — across line breaks,
  runs of spaces and curly quote marks — in Text Coding's search and the project search. In the
  project search, a `%` or `_` now matches only itself, so a search holding one can list fewer.
  (#1920, #1941)
- **Some controls are renamed or act differently.** The coding pages' letter shortcuts no
  longer act with Ctrl, Cmd or Alt held: press the letter alone. On an observation's clips,
  *Quote Clip* and *Unquote Clip* are now *Quote* and *Unquote*, *Merge Selected Clips* reads
  *Merge Selected (2 clips)* once two are selected, *Merge with Previous* comes before *Merge
  with Next*, and the copy items are last; a document's *Merge 2 Segments* is *Merge Selected
  (2 segments)*; a conversation's *Save Excerpt* is *Quote Selected Text*. On the Canvas, Enter
  on an item under *Unsorted* puts it in your writing instead of picking it up to drag.
  (#1904, #1940, #1982)
- **The example project gains a variable group, *Linking variables*, only when opened in
  1.9.0.** An example opened before keeps its old form. (#1993)

### Added

- **A *Patterns* option beside *Color palette*, for charts that tell groups apart by colour.**
  *Off* (the default) adds a pattern only once a chart runs out of colours (see *Fixed*). *With
  color* draws a pattern — stripes, dots, a grid — over each group's colour, the first group's
  left plain, so up to seven groups can still be told apart when the chart is printed in grey
  or read by someone who cannot tell the colours apart; past seven, each group's colour and
  pattern together still set it apart. *Black and white* draws the chart in ink alone — black
  on white, or light grey on the dark theme: solid, white, grey and patterned bars, each
  outlined, each line with its own marker and dash, and the group names in the chart's text
  colour. It is offered on grouped bar, line and dumbbell charts and stacked bars, in
  Comparisons (the grouped bars and the dumbbell) and on the qualitative comparison's bar
  chart; it is saved with the chart, so a Canvas and its exported images show it too. On a
  dumbbell, *With color* is greyed out: a dot has no fill to pattern. A value printed inside a
  patterned bar sits on the bar's own colour, so no pattern runs through its figures.
- **A saved recovery key can now be imported, so a lost or reset keychain no longer locks
  you out of your data.** When Mixed Measures cannot open its data at startup because the
  key it keeps in the system keychain is lost, damaged or missing, the message now offers
  *Import recovery key…* (on Linux, once the system keyring is running): choose the file you
  saved from *Settings › Data protection › Save recovery key…* (or a text file holding only
  the key). Mixed Measures first checks that the key opens your data — a key that does not is
  refused, and nothing is changed — then asks before using it, stores it in the keychain, keeps
  any old key file beside it under a new name, and opens your data. Until now the message
  could only say the key could not be imported yet. One case is not yet covered: if the data
  is also damaged where that check reads it, the right key is refused too (#1960). A fresh
  install still does not ask for a key: to move projects to another computer, use *Export
  Project*. (#1742)
- **When Mixed Measures cannot start because its data is damaged, the message now offers
  *Restore the newest backup…*.** Until now the message could only say what was wrong:
  Backup history, where a backup is restored, is in Settings, which the app could not open.
  Mixed Measures finds the newest Automatic, On quit or Downloaded backup that opens and
  passes its check, names it as Backup history does, lists its projects, says whether a newer
  backup could not be used, and asks before restoring it. If part of that backup turns out to
  be damaged while it is restored, nothing is changed, and choosing *Restore the newest
  backup…* again offers the next newest. A "Before a restore" or "Before a withdrawal" backup
  is never chosen, and when a "Before a withdrawal" backup in the backups folder is newer than
  the chosen one, the message says a participant was withdrawn after it, because restoring
  brings their data back. Your current data is kept, as a "Before a restore" backup, and
  Mixed Measures then opens. If the data cannot be read because it was copied from another
  computer or installation, the message on an encrypted install also offers *Import recovery
  key…*, for that installation's saved key. (#1742, #1958)
- **A rating scale can be set where codes are defined.** Select a code on the Codebook page
  and its panel now shows its *Rating scale* — the range, the step and the labelled points —
  with *Add rating scale…* or *Edit rating scale…*; each code in the Codebook side panel has a
  gauge button that opens the same dialog. Until now a scale could be set only from a code's
  *…* menu on a conversation, document or observation page, which stays hidden until the
  pointer is over the code or the keyboard reaches it. On the Ratings page, an empty queue now
  says where a scale is set, with a link to the Codebook. (#1946)
- **Codes with a rating scale are marked in the code lists.** The Codes panel on every coding
  page, Text Coding's code list and the Codebook side panel show a small gauge and the
  scale's range (for example *1–3*) beside a code that has one, and a screen reader hears
  "rating scale 1 to 3". (#1947)

### Fixed

- **Damaged data no longer opens onto an app in which nothing works, and the message for it
  says what is wrong.** On some damaged databases Mixed Measures started, and then every
  screen failed to load — the project list and Settings included — on every launch, with no
  message; on others it stopped with "Mixed Measures could not start. DatabaseError: … [SQL:
  PRAGMA foreign_key_check] (Background on this error at: …)". Where the damage is in what the
  first screen reads, or in the check Mixed Measures makes at every start, it now stops at
  startup, says the data is damaged and what to do, and offers *Restore the newest backup…*.
  A database damaged elsewhere still opens, and the damage is reported where it is met: a
  backup is refused, and Settings says so. (#1742)
- **One damaged part of the database no longer stops the rest of the app from working.**
  In the desktop app, whose data is encrypted, once one screen met a damaged part of the
  database, the screens opened after it could fail too — Settings and Backup history
  included, the way to restore a backup — until Mixed Measures was restarted. Now only what
  reads the damaged part fails: Settings still opens, says when a backup was refused because
  of the damage, and can restore an earlier one from Backup history. (#1937)
- **Restoring a backup now works when the current database is damaged.** In the desktop
  app, whose data is encrypted, a damaged database could not be copied, so the restore
  — the way back the app itself suggests for a damaged database — stopped before it began
  and said to free some disk space, which was never the problem. The restore now goes
  ahead and keeps the damaged database as it was, in the “Before a restore” backup, so
  nothing is thrown away. That backup cannot be restored, and the app now says so
  wherever it appears: when the restore finishes, if it fails partway, and if you try to
  restore that backup. When a restore does stop because its first copy could not be
  made, it mentions disk space only when the disk is full. (#1741, #1959)
- **Restoring a backup now says when it would bring back a participant who was withdrawn.**
  A backup taken before a participant was withdrawn still holds their data, and restoring it
  from Settings › Backup & Data — from Backup history or from a file — brought that data back
  without a word, and replaced the app's record of withdrawals with the backup's, from before
  theirs. Before you restore, the backup's details now name, by ID and project, the
  participants it holds who have since been withdrawn (the first 20, then how many more), and
  *Restore complete* names them again, so you can withdraw them again once the restore has
  finished. If Mixed Measures cannot check, it says so. It checks participants only: a
  withdrawn person's survey answers or transcript turns that were not linked to them when the
  backup was taken are not yet noticed. (#1936, #1961, #1989)
- **Searching survey answers now finds a phrase copied from the answer itself.** An answer
  with a line break, a tab, a double space or a non-breaking space — common in text pasted
  from Word or email — shows each of them as one space, and a phrase copied from it carries
  a plain space, so Text Coding's search, and the project search (Ctrl+K or ⌘K) over the same
  answers, found nothing while the words were on screen. Both now treat any run of spacing as
  one space, Text Coding's search ignores spacing at either end of what you type, as the
  project search already did, and the project search shows and marks a phrase it found across
  a line break. A `\` in Text Coding's search now finds itself, and `%` and `_` in the project
  search's answers no longer stand for other characters. The project search's transcripts,
  passages, notes and memos still compare the characters exactly (#1933, open). (#1920)
- **Searching survey answers now finds a phrase typed with the keyboard's apostrophe in an
  answer written with a curly one.** Word, Outlook and phone keyboards write ’ for an
  apostrophe and “ ” for quotation marks, so a search for *didn't* typed on a keyboard found
  nothing in an answer that said *didn’t*, though the two look alike on screen — in Text
  Coding's search and in the project search's survey answers alike. Both now treat the curly
  and other typographic quote marks (including „ ‚ and the ´ and ` some people type for an
  apostrophe) as the keyboard's ' and ", either way round, and the project search still shows
  each answer with its own marks. (#1941)
- **Text Coding now has a way back to the data.** The Data view's *Code Text* opens Text
  Coding, which offered no way back but the top bar's menu or the browser's Back. A link at
  the left of its toolbar, named for the dataset (*← Survey data*), opens that dataset's Data
  view; with questions from several datasets it follows the question on screen. (#1921)
- **A group comparison placed on a Canvas draws with its own settings.** It took those of the
  Descriptives chart saved beside it — its palette, reference line, axis range, data-label
  setting, bar size and font sizes — on the Canvas and in its exported images, so a comparison
  saved in *Warm* appeared in the Descriptives chart's colours, and could carry a reference line
  or axis range it never had. It now takes the palette chosen for it in Comparisons, and the
  defaults the Analysis page gives it for the rest. (#1919, #1966)
- **A stacked bar with more answers than its palette has colours no longer draws two answers
  alike**: an answer past the palette takes a colour again with stripes, as a group does —
  a 7-point scale in the *Likert (5-point)* palette drew its sixth answer exactly like its
  first.
- **A dumbbell chart with three or more groups now gives each group a line of its own.**
  On one shared line, the groups' confidence intervals ran into one another, a value could
  sit on another group's dot, and values that collided were left off — the example
  project's *Post_Score* by *School* showed 6 of its 9. Now each group's line holds its
  name at the left, its dot and interval, and its value in a column at the right, so every
  value is printed, on screen and in exported images. Two groups get lines of their own
  too when confidence intervals are shown, since both intervals sat on the one line; two
  groups without them keep the familiar single line. Each line is named, so these charts
  no longer need a legend; they are taller than before. (#1889)
- **On a two-group dumbbell, two values close together are now both printed**, one above
  and one below, where before both were left off; if one cannot fit, a line under the
  chart says how many are shown. A group with no value is named under the row's name
  instead of on the plot, where it could cover another group's value. (#1889, #1431)
- **Vertical bar charts no longer print their values on top of one another.** With many
  categories (the example project's *Post_Score*, 44 bars) or grouped bars at any width,
  the values ran together into one unreadable string. Now, when they do not all fit
  upright, they all turn sideways; where even that does not fit, a value is shown only
  where it clears the others, larger values first, and a line under the chart says how
  many are shown — *"16 of 44 values shown; the rest do not fit at this width"* — on
  screen and in exported images. A negative bar's value is written below it, and with
  confidence intervals on, each value sits above its interval line instead of on it.
  (#1911)
- **Vertical bar charts' names under the axis no longer run together, and a grouped chart's
  legend no longer sits on them.** Crowded names are shown at a regular step — every second or
  third, fewer on a narrow chart — and a bar whose name is not shown keeps it in its tooltip. A
  long first name is no longer cut off at the chart's left edge. The chart gives its names the
  room they take, so where names are short the plot is now taller. (#1911)
- **The saturation curve's "Total" label is no longer cut off** at the chart's right
  edge. (#1911, #1603)
- **Charts with more than four groups no longer draw different groups alike.** Grouped
  charts had four colours, so a fifth group looked exactly like the first — on the example
  project's nine schools, three were the same purple bar. There are now eight colours (the
  first four as before, so up to four groups keep their colours); a ninth group
  takes the first colour with diagonal stripes, a seventeenth with dots, and so on — in the
  bars, the legend and exported images. The Qualitative page's bar chart grouped by a
  variable keeps its own ten colours, so an eleventh group there still looks like the
  first. (#1889, #1912, #1980)
- **The line chart no longer draws two groups' lines alike.** Colour, dash and marker came
  round together every four groups, so the fifth line was drawn exactly like the first. Each
  group now takes one of five markers in turn, and a line is dashed only once its colour comes
  round again, so the second to fourth lines, dashed before, are now solid. Its legend shows
  each line's marker and dash, where it showed a plain bar of colour. The legend no longer sits
  on the names under the axis, and a long first name is no longer cut off at the chart's left
  edge. (#1912, #1434)
- **A grouped horizontal bar chart's legend wraps onto a second row** instead of running past
  the chart's edge, in Comparisons too; on a narrow chart or a Canvas, the last groups were cut
  off. (#1889)
- **Group names on charts are readable in dark mode and under every palette.** In dark
  mode a group's name — in a chart's legend or beside a dumbbell, and under each group's
  rows on the Analysis page's stacked bars and heatmaps — was drawn in a shade meant for a
  light background, so some names were hard to read; they now take shades made for the
  dark theme. With a palette chosen (*Warm*, *Monochrome*, *Blue*, *Likert (5-point)*),
  each name was drawn in that palette's colour, so pale colours made pale names — on a
  light chart *Warm*'s cream measured 1.14:1 against the 4.5:1 text needs — and dark ones
  dark names in dark mode; a chosen palette's names are now in the chart's text colour,
  and the group's colour stays on the swatch or dot beside each name. (#1918)
- **Horizontal bar charts no longer print a value on its confidence-interval line.** In
  Comparisons' grouped bars, and on horizontal bar charts with intervals shown, each value —
  and its *(n=…)* — now starts past the end of its interval line, which ran through it. With
  values inside the bars, a value whose bar end the interval crosses moves to the start of
  the bar. A negative value is written beside its bar instead of over it, and a long value
  with its *(n=…)* is no longer cut off at the chart's right edge. (#1889, #1922)
- **A value that does not fit inside its bar is now said, not dropped or drawn past the bar.**
  On horizontal and qualitative bar charts showing values inside the bars, a bar too short for
  its value showed none without a word, and a qualitative grouped bar drew its value centred
  whether it fitted or not. Now a bar too short or too thin for its value shows none, and a
  line under the chart says how many are shown, as on vertical bar charts; a qualitative
  grouped bar's values sit at the bar's end, as on the other charts.
- **Grouped horizontal bar charts draw their bars at the size set for them.** Comparisons'
  grouped bars, grouped frequency bars and qualitative grouped bars were squeezed thinner than
  set once they held several groups (Comparisons' 20-pixel bars drew at 14 with three groups);
  these charts are a little taller. (#1922)
- **On a grouped vertical bar chart, a group with no value is marked "—" in its own place**
  beside the other groups' bars, instead of on top of another group's bar. (#1430)
- **A stacked bar's values no longer run across the next answer, or go missing without a
  word.** On a qualitative stacked bar with values inside, a value wider than its piece of the
  bar was drawn across the pieces beside it; on a stacked bar in Descriptives, a value in a
  narrow piece was left off even where it fitted, and one in a wider piece drawn even where it
  did not. Now each value is shown where it fits inside its own piece, and a line under the
  chart says how many are shown — on screen and in exported images.
- **A diverging stacked bar draws its middle answer in the middle.** Half of the neutral
  answer was drawn at the far end of each bar, past the most negative answer; it now runs
  across zero as one piece, its value beside the zero line. The tooltip lists the answers in
  the order of the scale. (#1923)
- **Exported chart images are drawn in the app's own font.** The images in a Canvas's Word,
  HTML and PDF exports, and the chart PNG, SVG and ZIP downloads, were drawn in the
  computer's own fallback font. Where that font is wider than the app's, as on Linux,
  legend names broke mid-word (*"Franki n"*), a note under a chart wrapped onto the next
  heading, and a box plot's first name was cut off, in the export only. The charts in an
  export now match the screen, though a note under a chart can still break at a different
  word. An SVG download is about 0.1 MB larger, since it carries the font. (#1917, #1915)
- **A diverging stacked bar placed on a Canvas draws diverging**, on the Canvas and in its
  exported images. It drew as an ordinary stacked bar under the same title. (#1925)
- **On a narrow window, the names on the Analysis page's horizontal bar charts no longer
  take most of the chart.** A long name now wraps onto up to three lines in at most
  two-fifths of the chart's width, where it took its full length and left the bars a
  sliver — the example project's stacked bar showed none of its values at a 640-pixel
  window, and now shows three of five. (#1924)
- **The qualitative stacked bar keeps its bars visible when it has many codes.** Its legend
  is now drawn below the chart; inside it, it took the chart's height, so on a narrow window
  the bars were about 3 pixels tall and the source names ran into one another. (#1916)
- **Codes with no colour of their own are told apart on the qualitative stacked bar**, where
  all of them were drawn in the same grey. They take ten colours in turn, so past ten such
  codes a colour comes round again; a code with a colour of its own, or its category's,
  keeps it. (#1913)
- **The Data Quality chart's 5 %, 10 % and 20 % markers no longer print on one another**
  on a narrow window; a name that would touch another moves to a second row. (#1916)
- **A 100 % stacked bar's axis ends at 100, and a bar chart of means below zero ticks at
  round values.** The axis ended at "100.01", and a bar chart of means with one below
  zero ticked at −3.0909, 1.9091, 6.9091; it now ticks through 0 at round values.
  Comparisons' grouped bars can still end their axis on an unround value, such as 161
  (#2001). (#1914)
- **A saturation curve with many sources names every few sources instead of every one.** With
  a few dozen sources or more, the names under the axis ran together into one unreadable band;
  now the curve names every second, third or tenth source — as many as fit — and every source
  keeps its point and its tooltip. (#1927)
- **A line chart's names under the axis no longer run into one another on a narrow window.**
  Where long names do not all fit, every second one is named, or every third or fewer —
  as many as fit — as on bar charts. (#1929)
- **A box plot's angled group names are no longer cut off.** Long names lost their first
  letters at the chart's bottom edge, and the first name also at its left; the chart now gives
  the names the room they take, so it is a little taller when they are long. (#1928)
- **A reference line on a horizontal bar chart now shows its value.** The number was drawn
  outside the chart, so only the dashed line appeared; it now stands above the chart on its
  line, on a grouped bar chart of means too. (#1931)
- **The scatter matrix's correlations no longer print on top of the points.** Each small
  scatter's *r* now sits in a strip above its points; it was drawn in the corner where a
  positive correlation's highest points are. (#1930)
- **The dumbbell, box plot and Q–Q plot keep their text full size in a narrow window.** They
  shrank their whole drawing to fit, so in a 640-pixel window their names, values and axes
  were drawn at about half size, and on a Canvas a little smaller than set; they now lay out
  in the width they have. On a narrow dumbbell the names take at most two-fifths of the
  chart, and its axis shows fewer, rounder values where they would crowd — as it now also
  does on a wide page, where a mean ranging over several hundred printed its axis values on
  top of one another. (#1932)
- **A wide table on a Canvas exports whole.** A table wider than the Canvas — a comparison
  across nine schools, say — went into the Word, HTML and PDF exports as a picture cut to the
  Canvas's width, with its scrollbar. HTML and PDF also printed the whole table as text below
  it, but Word puts no table beside a picture, so there most groups' figures were not in the
  document. The picture now holds the whole table. The qualitative summary, heatmap,
  co-occurrence, comparison and Timeline tables are also exported whole when saved as a
  picture from the Qualitative page. (#1888)
- **A Timeline on a Canvas shows a model's coding on the Machine layer while blind mode is
  on.** A Timeline saved on the Machine layer drew nothing on a Canvas while blind mode was on,
  under a note saying it showed only your own coding, and its exports held nothing either: an
  empty table in Markdown, HTML and PDF, and in Word a picture of the empty Timeline with that
  note inside it. It now draws the model's coding, as the Qualitative page does; the note shows
  on people's coding only. (#1877)
- **The Codebook's filter box keeps every letter you type.** Typing quickly could drop letters
  — *fidelity* became *y* — so the codebook was filtered by something you had not typed. (#1891)
- **The Comparisons view's screen-reader status line now says when its test changes.**
  Turning on the non-parametric test, or choosing another test, now puts the test the
  comparison ran in the status line, and, when no test can run (a t-test over more than two
  groups), the reason. The status line was on the Descriptives tab, where no comparison runs,
  so it never said anything. (#1890)
- **A project file holding an impossible number is refused, naming the field.** A damaged or
  hand-edited project file could carry *Infinity* or *NaN* inside a saved setting — a
  variable's scale values or a code's rating labels, for example — or a whole number too large
  for any number field, such as 1 followed by 400 zeros. The first imported, and then the
  dataset's Data view, or every list of the project's codes, failed to load; the second failed
  the import with a general error, and checking the file before a merge or an overwrite failed
  outright. The import now refuses the whole file and names the field, as it has for number
  fields since 1.8.0. Such a large number given as a rating reads as unrated, and as the bound
  of a rating scale in a codebook file it imports the code without its scale, as other
  unreadable scales already did. (#1878, #1880)
- **A Word document or workbook of a certain size is no longer refused as damaged.** A file
  whose text compressed very well and ended just past a whole number of megabytes could be
  refused as corrupt or damaged, although it was not. (#1879)
- **Notes on documents and on survey answers are in the audit trail.** Adding a note to a
  document passage wrote no entry in the project's audit trail, and nor did adding, editing
  or removing a note on a survey answer in Text Coding — so the Excel export's *Audit Trail*
  sheet left them out. Each is recorded now, like a note on a conversation or an
  observation. (#1895)
- **The Overview counts variables as the Datasets list does.** The Overview left out
  demographic and *Skip* columns, so it could say 27 variables where the Datasets list's
  *Variables* column added up to 28 for the same project. Both now count every column. (#1901)
- **Ctrl+C copies on the coding pages.** With a passage selected on a conversation,
  document, observation or Text Coding page, Ctrl+C (Cmd+C on a Mac) opened *New Code*
  and copied nothing, Ctrl+S quoted the passage, Ctrl+N opened a note, Ctrl+J jumped to the
  next uncoded passage, and on an observation Ctrl+P cut a new clip — the letter shortcuts
  fired whatever was held down with the key. A letter shortcut now acts only when Ctrl, Cmd
  and Alt are not held, so those combinations are the browser's and the system's; a symbol
  typed with Alt or AltGr, as some keyboard layouts need, still counts as that symbol. The
  same holds for the Codebook page's M and G, the reconciliation grid's J and K, and the
  number keys on a rating. (#1940)
- **A value printed inside a bar is black or white, whichever reads on that bar.** It was
  always white, so on a light bar — yellow, cream, a light grey or blue — it all but vanished:
  on the default stacked bar's answer colours, white was too faint to read comfortably on 15 of
  16. This holds on every chart that prints values inside its bars (stacked, grouped, frequency
  and qualitative bars), with or without *Patterns*. (#1942)
- **Re-including a group in a comparison keeps your place.** Unticking a group under *Exclude
  Groups* starts a new comparison, and while it loaded the list showed only the groups still
  excluded, so the tickbox just unticked vanished and keyboard focus fell back to the top of the
  page. The list now stays as it was until the new comparison arrives. (#1910)
- ***Welch's t-test* stays unavailable while a comparison reloads after you change the test.**
  After changing the test type, the option was briefly offered for a comparison with more
  than two groups, which the t-test cannot run. It now keeps saying why it is unavailable
  until the new comparison arrives. (#1893)
- **The Comparisons panel says more clearly what its controls do.** *Exclude Groups* and
  *Test Type* now name the groups of controls they head, so a screen reader says what
  ticking a group does. With the non-parametric test on, the three test types stay
  reachable with the keyboard and say why they are unavailable, where before they were
  skipped and the reason showed only on hover. A row whose test was not run gives its
  reason once, not on every one of its cells. (#1910)
- **Two controls report their values correctly to assistive technology.** Each confidence
  interval on a dumbbell chart is named once, by its point, with the interval's method;
  a second, shorter name inside it left out the method and the unit, so the two could
  disagree. And the Codebook's
  *Maximum segments* box states the same range as *Minimum segments*, where it reported a
  range of 0 to 0. (#1909)
- **Three more view switches follow the arrow keys.** On the Qualitative page, an arrow key
  on the Lens's *Codes / Categories* switch changed the view but left keyboard focus on the
  choice you had left. On Text Coding, the *Coding / Cross-Analysis* and *By Text / By Record*
  switches ignored the arrow keys and made every choice its own Tab stop. All three now work,
  and look, like the app's other switches: the arrow keys, Home and End change the choice and
  focus moves with it, and each switch is one Tab stop. (#1883, #1892)
- **Empty pages say what is true.** On a project with no codes, the Ratings page said every
  coded passage had been rated; it now says there are no codes to rate yet, or, when codes
  exist, that none has a rating scale yet. On a project with no datasets, Variable Groups
  said every column was assigned to a group; it now says there are no columns yet, and *New
  variable group* says why it is unavailable. Its empty state no longer says two datasets are
  needed: a variable group can hold one dataset's columns, and only *Suggest Groups* needs
  two. (#1900, #1905)
- **The participant table's ID column is described as IDs.** The Variables view and the Data
  view's column menu told you its values were scores recomputed from your coding; they now
  say it holds each participant's ID, kept in step with the Participants page. (#1894)
- **The Variables view names its dataset.** The top bar read only *Variables*; it now reads
  the dataset's name beside it, as the Data view does, and both views show the dataset's
  record count. (#1903)
- **Old links keep their settings.** An old bookmark to a chosen Canvas
  (`…/analysis/integrated?canvas=…`) opened the Canvas without it, and one to the starred
  quotes lost the rest of its address; both now land with everything they held. (#1898)
- **The list pages' empty states match each other more closely.** The Observations page's
  import button is its own teal, where it was another workspace's green; the Documents page's
  icon and button take its siblings' form (*Import Document*); the Datasets page's sentence
  reads cleanly; and the Codebook's empty state draws an icon where an emoji showed as a box
  on Linux. (#1896, #1902)
- **Memos and notes use the workspace colours.** Their filter chips and tags had colours of
  their own — conversations teal where the top bar shows green, datasets sky, observations
  rose — and a chosen chip's white text was hard to read. Each chip now takes its workspace's
  colour from the top bar (Project, Codes and Canvas are plain), and every chip reads clearly
  in light and dark. The Memos side panel now has the Codebook panel's header, its filter
  chips wrap instead of scrolling out of view, and both panels end with *Open full page*.
  (#1902)
- **The rating strip can be clicked on the conversation page.** After you applied a code
  that has a rating scale to a turn, the transcript was drawn over the strip that opened
  beneath it — on a 1366×768 window none of its points could be clicked, and the
  transcript's search row scrolled out of view. The transcript now makes room for the strip,
  with or without a recording. (#1513)
- **The rating strip is on screen on the observation page too.** After you applied a code
  that has a rating scale to a clip, with the video at *M*, the size it opens at, the strip
  opened below the bottom of a 1366×768 window and the clip list was squeezed to nothing. The
  video now gives way first — *S*, *M* and *L* are the most room it takes — and the clip list
  keeps two rows; on a smaller window, where even the video at its smallest leaves no room, the
  page scrolls just enough to show the strip. An open strip no longer adds a second scrollbar
  to the window. (#1952, #1955)
- **Escape in a dialog opened from the Codebook side panel closes only the dialog.** It
  closed the side panel too. (#1953)
- **A link to a deleted conversation, document, observation, dataset or project says so.**
  Opening one that had been deleted, or an address whose number was mistyped, showed a blank
  page, an error, or a page of empty lists whose links led nowhere — and an address such as
  `…/datasets/12abc` opened dataset 12. Each now says the item could not be found, or that the
  address does not name one, with a link back to its list. A missing project shows this on a
  page of its own. (#1906)
- **After you create, import or merge a project, keyboard focus starts on its page.** After
  *Create Project*, *Import Project* or *Merge coding in…*, focus was left on the next page's
  *Skip to main content* link, at the top of the page; it now lands on the page's content, as
  it does after *Open the example project*. (#1907)
- **A note started for a quote stays with its conversation.** After *Add Note to Quoted
  Segment*, moving to another conversation you had already opened kept the *"Add a note to
  this excerpt?"* prompt, and the note was then refused (*"Segment not found in this
  conversation"*). Moving now starts the next conversation's Notes panel fresh, so neither the
  prompt nor a half-typed note is carried into it. (#1882)
- **A Canvas snapshot restore no longer throws away a change whose save failed.** 1.8.0 said
  that changes not yet saved are kept in the automatic *Pre-restore* snapshot; that was true
  only of a change still waiting to be saved. A change whose save had failed was in neither
  the snapshot nor the restored canvas. The restore now sends such a section again first, and
  if it still cannot be saved the restore stops, names the section, and leaves your writing
  on screen. (#1884)
- **Deleting a Canvas theme asks "Delete theme?".** The confirmation said "Delete section?" for
  a theme too, and *Undo* called a prose section a "theme" when it had been created or
  deleted. (#1897)
- **An item under *Unsorted* on the Canvas goes into your writing when you click it or press
  Enter on it.** A click did nothing and said nothing, and Enter picked the item up as if to
  drag it, so an item could be placed only by dragging it onto a theme in the outline, which
  shows from three themes. It now goes into the theme you last clicked into; until you click
  into one — on opening the Canvas, and again after the Spatial view — it asks you to click into
  a theme first, and an item leaves *Unsorted* only once it is in your writing. Adding from the
  Materials panel after a visit to the Spatial view did nothing and said nothing too; it now
  asks the same. A chart deleted since it was sent stays under *Unsorted* and says so, clicked
  or dragged: dragged onto a theme in the outline, it left *Unsorted* with nothing inserted and
  was announced as inserted. The item can no longer be picked up with the keyboard; dragging it
  with the pointer still works. (#1908, #1982, #2004, #2008)
- **A Canvas exported while the app is dark has readable charts.** Their images were drawn in
  dark mode's pale colours on a white background, so names, values and grid lines almost
  vanished in Word, HTML and PDF. The charts are now drawn in the light colours for the export
  — the window turns light for a moment while it runs. A Timeline exported in blind mode no
  longer carries the on-screen "only your own coding" notice inside its image; the file says
  whose coding it shows, in a line under the chart. (#1899)
- **The Codebook's *Tree* picture no longer includes its zoom buttons and hint.** *Export tree
  as PNG* printed the tree's *+ − Fit 100%* buttons and *Scroll to zoom · Drag to pan* in the
  corners of the image. (#1954)
- **The coding pages' right-click menus use the same words in the same order.** On
  observations, *Quote Clip* is now *Quote*, *Merge with Previous* comes before *Merge with
  Next*, and the copy items come last; a document's *Merge 2 Segments* reads *Merge Selected (2
  segments)*; a conversation's *Save Excerpt* reads *Quote Selected Text*. Text Coding's code
  list has the same category headings as the other pages, *Universal Codes* included. (#1904)
- **On Text Coding, an arrow key pressed on another control no longer moves the selected
  answer.** ArrowDown pressed on a tab, a toolbar button or a menu's button also moved it, so
  the next code shortcut could code an answer you had not picked. (#1945)
- **Reconciliation no longer reports consensus where nothing was compared.** Narrowed to a
  source that no two coders have coded, it said "All units have consensus — nothing to review"
  under a green tick; it now says that no two coders have coded the source yet. (#1950)
- **Groups numbered 10 and up are listed in order beside a comparison.** *Exclude Groups*
  listed grades 9–12 as 10, 11, 12, 9 beside a table reading 9, 10, 11, 12, and so did a
  chart's *Hide groups* under two groupings. (#1944)
- **A typo in a number cell no longer erases the value stored there.** In the Data view,
  text a number variable cannot read — `4-2`, say — was saved as an empty cell when you pressed
  Enter or Tab, with no message and no undo. The cell now keeps its value and says the variable
  takes a number. (#1991)
- **Moving to another source closes an open rating strip.** Left open on the next
  conversation, document or observation — or, on Text Coding, the next record or question —
  it rated the passage you had left, and on the first three, undoing that rating erased the
  one it replaced. (#1965)
- **The example project shows its linked variables on *Variable Groups*.** School and
  Teacher_ID, matched across the example's datasets, were in no variable group, so five
  columns appeared nowhere on that page and the Data view's link from a School column to it
  led to nothing. They are now the variable group *Linking variables*; an example opened
  before 1.9.0 keeps its old form. A variable group of columns that are not numbers, imported
  from a project file, no longer gets a scale score it cannot compute, and the Data view's
  links to a row or a group of *Variable Groups* now land on it. (#1993)
- **Scrolling to the end of a panel no longer moves the whole window onto a blank area.** The
  Variables view with a variable selected did this at an ordinary window size such as
  1366 × 768; the Quantitative and Qualitative pages and the observation timeline did it in
  small windows. (#1995)
- **The Data view shows which cell is selected and which the keyboard is on.** Neither was
  drawn, so a click and the arrow keys moved through the grid with nothing to show where you
  were. A clicked cell now has a blue outline, and the cell the arrow keys reach a green one.
  (#1992)
- **Choosing *New canvas…* in the canvas picker leaves you typing the new canvas's name.**
  Keyboard focus went back to the picker behind the dialog, so the next key went nowhere.
  (#1994)
- **A Timeline of the *Machine* layer on a Canvas says it shows a model's coding.** On the
  Canvas and in its exports it looked like a Timeline of people's coding of the same codes. It
  now names the model whose codes it shows, in a line above the figure and in every export of it
  (in Word, under the picture). A chart saved from now on from the Qualitative page's *Machine*
  or *Consensus* layer carries its layer in its automatic name (for example *5 codes · Machine
  layer*); charts saved before keep their names. (#1990)
- **A rating scale that runs below zero reads "−2 to 2".** The rating strip wrote it "−2–2",
  which reads as two dashes, and so did the note on rating scales when merging codes and the
  *Reconcile codes* step of a project merge. (#1985, #1520)

### Changed

- **A frequency chart of one variable draws all its bars in one colour.** Each bar is
  already named on its axis, so a colour per answer added nothing. An answer given a
  colour of its own in Chart Options keeps it, a palette chosen there still colours answer
  by answer, and stacked bars keep a colour per answer.

### Security

- **Moved the desktop app to Electron 44.12.1** (from 44.11.2). It carries the security
  fixes of Chrome's 1 December update, none of them reported as exploited, and the
  44 line's other fixes since 44.11.2. No change in how the app behaves. (#1795)

## [1.8.1] - 2026-12-07

### Fixed

- **Choosing *Welch's t-test* for three or more groups no longer tests just the first
  two.** It compared the first two groups in the list and named neither them nor the
  groups it passed over (on the example project, two schools out of nine). A t-test
  compares two groups, so the table, and the test line under each chart, now say why
  there is no result and what to do: choose *Auto* or *One-way ANOVA*, or exclude groups
  until two remain. A group left out for holding only one value does not count, so three
  groups of which one has a single value still get a t-test on the other two. The option
  itself says it is unavailable when no variable in the comparison could use it. The CSV
  and the Canvas say the same, and so does the R script for a comparison by one variable
  (the script does not yet reproduce a comparison by two). A saved chart or Canvas chart
  that used it now shows "—" with the reason, and a Canvas chart says its figures have
  changed. (#1856)
- **The R script's group comparisons now put the two groups the same way round as the
  app.** Where a grouping variable's own order differs from the order the app lists its
  groups in (an ordinal scale with Low and High, which the app lists High first), the
  script's t-test compared them the other way round, so t and its confidence interval had
  the opposite sign. The p-value was the same. The Mann–Whitney W follows the app's order
  too. (#1550)

### Security

- **Updated the library that handles moving between pages** (react-router 8.5.1).
  It clears six published advisories. One of them reached this app: a specially
  crafted address could make matching it slow. The other five are about server
  features the app does not use. No change in how the app behaves. (#1874)

## [1.8.0] - 2026-11-28

### Upgrade notes

- 🔴 **The first start removes missing-value rules from the participant table's score columns,
  so a figure over a score can change.** 1.7.0's *Also apply these missing values to the other N
  columns* could write a rule onto the rating scores the app keeps for each participant, which
  then left a score equal to the rule's value out of every mean, count and test, and blank in the
  datasets workbook. The first start of 1.8.0 removes those rules, as do restoring a backup and
  importing a project file that carries them: such a score counts again, so a mean, a count or a
  test over it can differ from 1.7.0's, and the results saved over it are marked out of date
  until recomputed. Only a project where that box reached a participant table is affected.
  (#1799)
- **Coming from 1.7.0, nothing else changes in your database, and project files keep their
  format.** Apart from the repair above, the first start makes no change to the database: there
  is no database update this time, and so no copy taken before one. Coming from an earlier
  version, it also makes the changes the earlier versions' notes below describe, and takes a copy
  of the database before them. The `.mmproject` format stays at version 8. Some project files
  1.7.0 imported are now refused, saying why (see *Security*).
- **Each backup now checks the database first, so a database damaged before the update is
  reported at the first backup after it.** That backup is not saved, and Settings and the top
  bar say so; restore the newest earlier backup from *Backup history*. On an encrypted install
  such a restore can be refused with a message about disk space that is not the cause (#1741).
  On a large project each backup takes longer: about 14 seconds more on a 546 MB database, about
  21 when it is encrypted. (#1738)
- **The Quote Board on the default *Coders* layer shows people's coding only.** On a project with
  a consensus layer or a model's imported coding, 1.7.0's board put those codes on each quote
  whatever layer was chosen. A quote now sits under the codes its layer's and coders' coding
  gives it — one only the consensus layer or a model coded sits under *Uncoded* — so a code's
  quote count, what the code filter finds and the `codes` and `categories` columns of the board's
  *Export CSV* can differ from 1.7.0's. The coder filter now narrows the board too, and its CSV
  then begins with a *Scope:* line above the header, as it does on the *Consensus* or *Machine*
  layer. (#1758)
- **Co-occurrence counts only the codes ticked in the Lens.** With some codes ticked, the matrix
  on screen and its CSV hold only those codes' rows and columns, and the chart's *N* counts only
  the passages holding a ticked code, so it can be smaller than 1.7.0's; each pair's count is
  unchanged. A script that expects every code's row in the CSV needs every code ticked, or none.
  A co-occurrence chart already on a Canvas keeps every code. (#1758)
- **A saturation curve's *Chart N* is its number of sources.** 1.7.0's Qualitative view printed
  the previous chart's count there, or nothing, and a Canvas embed printed none. (#1756)
- **The datasets workbook heads its columns by name.** Each dataset sheet's first row now names
  each variable as the app shows it (its name, else its question text), where 1.7.0 wrote the
  app's own code: `C001`, `C002`… for an imported variable (CSV, Excel or SPSS), `M001` for one
  you made, `D001` for one made from a recode, `C1` for a computed one. A rule's column follows
  its variable (`Age [numeric]`, was `C003 [numeric]`), and the Grouped Metrics sheet's *Group
  By* names the variable the same way (it gave the code). A code your file brought (a LimeSurvey
  `G01Q03`) still heads its column. Two variables with the same name each take their code in
  parentheses (`School (C004)`), and one with no code a number (`School (2)`). Columns keep their
  places, so a script that reads the sheets by position needs no change; one that looks a column
  up by its old heading does. The Data Dictionary keeps its ten columns and adds two at the end,
  *Data sheet heading* and *Rule column heading*, which join each heading back to its *Code*. The
  R export is unchanged. (#1779)
- **A Full Export workbook made without *Coded data* no longer holds the *Ratings* sheet.** On a
  project with a rating scale, 1.7.0 wrote it whichever sheets were ticked; a script that reads
  it from such a file needs *Coded data* ticked. (#1813)
- **A conversation's speaker filter works the other way round.** A ticked box means that speaker
  is shown, and unticking one hides them; in 1.7.0 the first box you changed showed only that
  speaker. (#1760)
- **Window and tab titles now include the project's name,** so it shows wherever the computer
  lists windows by title, such as the taskbar, the window switcher and a screen-sharing app's
  list of windows. A conversation's, document's or observation's own name is not in a title.
  (#1770)
- **On Linux, this is the last update the app installs by itself.** From 1.8.0 on, Settings →
  Software update says when a new version is available and links to the releases page; download
  it there and use it in place of your AppImage. (#1446)
- **A Docker Compose install now answers only on the computer it runs on** (`127.0.0.1`);
  reaching it from another computer needs authentication put in front of it first. (#1740)
- **Some controls are renamed, and some are no longer offered where they did nothing.** Chart
  Options' *Scale order* is *Category order*; the Qualitative page's header *Export CSV* is
  *Frequencies CSV*, and the Comparisons view's *Export CSV* is *Comparison CSV* (each writes the
  file it always wrote); Merge's *Collapse exact matches* is *Collapse near-exact matches*;
  Settings' *Include video* is *Include video in the download*; the Overview's *Export Project*
  is *Export Project…* and opens the Export dialog; and in the Canvas's Spatial view the toggle
  that shows material previews on the cards is *Previews* (it read *Materials*; the *Materials*
  drawer button is unchanged). On Linux, *Restart to update* no longer appears. *Error bars (95%
  CI)* on a frequency bar chart, *Totals row* on the Summary Table, *Chart N* on the Timeline,
  and *Bonferroni adjustment* and *Color Palette* beside the Quantitative Comparisons table are
  among the options no longer offered; none of them changed what was drawn. (#1737, #1754,
  #1757, #1758, #1759, #1763, #1764)

### Added

- **Build a joint display step by step.** *Step by step*, in a joint display's header, opens
  five steps named for the Pillar Integration Process (Johnson, Grove & Clarke 2019) and its
  extension (Gauly, Ulahannan & Grove 2024), to open in any order: **Listing** shows every code
  with material in each code strand's sources (universal and inactive codes aside, as in the
  display's builder), saying whose coding it counts — every person's, or in blind mode your own
  — and every variable of each survey strand that a cell can summarise (the one forming the
  groups aside), with the constructs each is on, and counts what is on no construct yet (a
  count, never a requirement); **Matching** places an item on a construct, or on a new construct
  named after it; **Checking** lists what the app can count — a strand with nothing on a
  construct, and why; a pair with nothing on either side; a fit not recorded; a meta-inference
  not written; numbers that moved — and leaves the peer debrief to a person; **Pillar building**
  holds each construct's fit and meta-inference, the same fields as the open construct;
  **Write-up** opens the Report view. The app suggests no match, fit or inference. Every change
  is saved to the display as you make it, and Ctrl+Z in the section's text takes it back (the
  toolbar's Undo does not); nothing about the walkthrough itself is saved. On a very large
  project the listing can take about a minute.
- **The worked example opens inside the app.** With no projects yet, the project list
  offers *Open the example project*: Ferncrest, a fictional school district's evaluation
  of a new math curriculum, rebuilt for this release. Its codes sit on what each passage
  says, and it carries quotes, memos, a rated code, a second coder on two focus groups,
  teachers linked to their fidelity records, and a joint display on the Canvas. The
  project list used to send you to the website for a copy made with version 1.0.0. The
  example's two coders are fictional, and their coding is shown to you in the example when
  it opens; because they join the app's list of coders, your other projects then open in
  blind mode too, and still do after the example is deleted, until the two coders are
  archived in Settings › *Coders on this install*, which then hides the example's coding by
  default (#1772). Blind mode hides none of your own coding. (#1771)
- **A *Joint display* button on the Canvas toolbar** opens the joint display builder for the
  section you are writing in, which could be reached only by typing `/` in a section and
  choosing it. In the Spatial view it says it works in the Writing view. (#1778)
- **The Export dialog opens from every page of a project.** The compact top bar — on the
  conversation and document workbenches, Text Coding, a dataset's Data and Variables views, the
  Codebook and the Canvas — now has an *Export project data* button; it had none, and no
  shortcut opened the dialog. The full top bar's *Export* button takes the same accessible
  name. (#1764)

### Changed

- **On Linux, the app now tells you about a new version instead of installing it.**
  Settings → Software update says which version is available and links to the releases
  page, and the update icon at the top of the window points you there; download it and use
  it in place of your AppImage. The AppImage is not signed, so the app no longer replaces
  itself with a download it cannot verify. Windows and macOS still update themselves,
  checking each update's signature first. (#1446)
- **A backup is checked before it is kept.** Its copy of the database must pass the
  check a restore makes; one that fails is not written and replaces no older backup,
  and Settings and the top bar say so until a backup passes or a restore replaces the
  database. This covers automatic backups, the backup on quitting, *Backup now*,
  *Download Backup* and the backup taken before a withdrawal, which then does not go
  ahead. The backup taken before a restore is not checked, so the check never stops a
  restore; but on an encrypted install a restore over a damaged database can still be
  refused, with a message about disk space that is not the cause (#1741). On a large
  project the check adds time to each backup: about 14 seconds on a 546 MB database,
  about 21 when it is encrypted. (#1738)
- **The recovery key's messages no longer promise an import the app does not have.**
  The recovery-key file and two startup errors said to import or restore the key; they
  now say this version cannot import it yet, to keep the file, and how to get help. A
  key file saved by an earlier version keeps its old wording. Importing a key is #1742.
  (#1120)
- **The datasets Excel export heads each column with the variable's name** — the name
  the app shows for it (the heading from your file, or the SPSS variable name) — instead
  of the app's own codes (`C001`, `C002`…, or `M001` for a variable you made). A survey
  code the app read from your file (a LimeSurvey code such as `G01Q03`) still heads its
  column. A rule's column follows its variable (`Age [numeric]`), and the Grouped Metrics
  sheet's *Group By* names the variable the same way. The Data Dictionary sheet has two new
  last columns: *Data sheet heading*, each variable's heading on its data sheet, and *Rule
  column heading*, the data sheet's heading for the column a recode rule's row describes.
  ⚠️ A script that reads this workbook's columns by their old headings needs updating; one
  that reads them by position does not, and the R export is unchanged (see *Upgrade
  notes*). (#1779)
- **Merging a colleague's copy: the bulk buttons fill in, and never replace.**
  *Collapse near-exact matches* (it was *Collapse exact matches*) and *Link close
  matches* act only on codes still set to *Add as new*, so one no longer undoes the
  other or a choice made by hand; *Add all as new* still resets every code. A button
  with nothing to change says why, and each code's note uses the buttons' words: an
  exact, near-exact (95% or more) or close name match. (#1763)
- **Importing a document *By Blank Line* keeps page numbers and headings,** and the
  preview says when it gives the same passages as *By Paragraph* — always, for a .txt
  file, whose paragraphs are already separated by blank lines. (#1763)
- **A frequency chart's categories can be put in order of size.** Chart Options'
  *Scale order* is now *Category order*, with a third choice, *Most common first*, for
  a variable whose categories have no order of their own, such as a school. Categories
  with the same count keep their usual order, and on a frequency table the cumulative
  columns then add up in that order. It is not offered while a variable whose answers
  have an order of their own is selected (a rating scale, a yes/no, or a number such as
  an age), nor on a Cross-Tab, and a Canvas chart saved with it returns to the usual
  order once its variable is changed to such a type. A category's colour moves with its
  place (#1790), and the table a Canvas export writes under the chart still lists the
  categories in their usual order (#1489). (#1737)
- **Chart Options offers only what the chart in front of you can use.** Where an
  option cannot act, it is not shown, or it says why. On the Quantitative page:
  *Variable sort* with one variable and no grouping, *Line overlay* with a grouping or
  one variable, *Axis range* on a log scale, *Add dimension* with no other variable to
  add, per-response colours on a heatmap or a grouped chart, *Per-variable n* where none
  is drawn, *Error bars* on a frequency bar chart (they were never drawn there; drawing
  them is #1788), *Group by* for a Group Aggregate, which cannot be split by group, and,
  under Comparisons, the table's *Color Palette* and *Bonferroni adjustment* (which only
  ever applied to Correlations). On the Qualitative page: *Sort* with nothing to reorder
  (one code, and on a heatmap or stacked bar one source), *Totals row* on the Summary
  Table (it always shows its totals), *Chart N* on the Timeline, and on Comparisons the
  palette with the table and the effect size with the bar chart. On both pages, the font
  sizes nothing on the chart reads. (#1737, #1757)
- **The saturation curve draws as soon as sources are chosen.** It counts every code,
  so it no longer waits for one to be ticked, and says that ticking codes does not
  narrow it. A saved curve is named *All codes*. (#1758)
- **The Qualitative page's header button is named *Frequencies CSV*,** the file it has
  always written, and the Comparisons view's own button *Comparison CSV*. (#1758)
- **Each window and tab is titled with its page and, in a project, the project's name,**
  then *Mixed Measures*, instead of *Mixed Measures* everywhere. A workbench is titled by
  its kind (*Conversation*), not by the source's name (see *Upgrade notes*). (#1770)
- **On the Participants page, *Withdraw* carries its word and its own colour,** so it no
  longer looks like the grey *Delete* bin beside it. Its accessible name now begins with
  *Withdraw*. (#1769)
- **The comparison table shows the test first.** The test's columns — the statistic (for
  two groups, the difference), the p-value and the effect size — sit right after the
  variable, before each group's columns, and the test's name is above the table, so with
  many groups the result is on the first screen. A Canvas export keeps its order: each
  group, then the test. (#1768)
- **Cohen's d says it uses the pooled standard deviation.** Comparisons print *d (pooled
  SD)*, on screen and in Canvas exports, and the comparison table's heading says *d on
  the pooled SD*. The comparison CSV's `d` column is unchanged. (#1782)
- **A failed save says why.** A save with no message of its own now shows the engine's
  reason when it gave one; *Something went wrong. Please try again.* when it gave none;
  and *Mixed Measures did not answer, so this change may not have been saved.* when no
  answer came. Undo and Redo say the same (with no reason from the engine they said *Undo
  failed* or *Redo failed*, and an undoable change *Action failed*). (#1776)
- **Formula errors are in plain words.** A computed variable's formula is refused with
  what is wrong and, in most cases, where — an unclosed `[`, `(` or `"`, a missing comma in
  `IF`, a single `=` (use `==`), two comparisons in a row (join them with `AND`) — counting
  characters from 1. The formula help shows `==`, `!=`, `<=` and `>=` as the characters
  to type (code text is no longer drawn with joined symbols anywhere in the app), and a
  formula that cannot run on the first rows says so in red, no longer under *Valid*.
  (#1780, #1781)
- **The Overview's *Export Project…* opens the Export dialog,** where recordings can be
  left out; it always included them. (#1754)
- **Qualitative Descriptives offers *Select all N sources*** when no source is chosen,
  selecting every source the sidebar offers, and opens the Sources panel to show them.
  (#1767)
- **A search or filter that hides a selected item deselects it, and says how many**
  (*Deselected 2 hidden clips.*), in the conversation, document and observation
  workbenches and in Text Coding, so a merge or a code shortcut can no longer act on
  something you cannot see. Moving to another conversation, document or observation
  also clears the selection, and an undo or redo made after the move no longer selects
  anything in the new one; a code shortcut could code a turn chosen in the previous
  one. (#1766, #1800)

### Fixed

- **Appending to a numeric variable with value labels on only some of its codes** now
  keeps each new number, and gives a labelled code its label (numeric, percentage, nominal
  and binary variables; ordinal ones are #1730). Declaring a missing value on such a
  variable, of any type, no longer blanks the numbers of its unlabelled codes. Numbers an
  earlier version already blanked are not restored by the update. (#1729)
- **An append says which derived variables it did not fill.** A variable made with
  *Create as new variable…* holds a copy, so the new records are empty in it; the
  results now name it and link to its source. Refilling it is #1733. (#1732)
- **Typing a code into a value-labelled variable you made keeps its number.** On a
  hand-made variable with value labels, a number typed into the Data view's grid was
  stored with no number, so it left every mean and test. A typed cell is now stored as an
  appended one is: a labelled code takes its label, any other number keeps itself
  (ordinal variables are #1730). A yes/no variable whose answers were relabelled offers
  its own labels. Cells typed in an earlier version keep what they stored. A labelled
  cell (*Third grade (3)*) opened for editing now shows its code; the number editor opened
  empty over it, and Backspace then Enter left the cell unchanged. (#1796, #1821)
- **The participant table's tool-maintained score columns no longer take missing-value
  rules** through *Also apply these missing values to the other N columns*, and the rules
  an earlier version wrote there are removed when this version opens the install or a
  restored backup, or imports a project file that carries them — those scores count
  again, and the results saved over them are marked out of date. The Variables view's
  note on such a column says why it takes none (an empty cell already means no usable
  rating); it said anything set there would be overwritten by the next refresh. (#1745,
  #1799, #1826)
- **Import Dataset no longer offers value labels on an Identifier or free-text column**
  (on an identifier they changed its type, and the import failed with a general error),
  and when the link column cannot be used the message names it and what to change.
  (#1753)
- **Text Coding's first visit no longer stalls.** It could wait up to 5 seconds, and on
  about four in ten new projects it hit a server error it retried silently. (#1726)
- **Text Coding past its first page of texts:** *By Text* loads the column on screen, so
  *Next column* no longer shows "No texts found. Try adjusting your filters." and the
  count and *Load more* are that column's; *By Record* counts every record and shows
  each record's answers together; and an empty table blames the filters only when one
  is set. (#1755)
- **Documents:**
  - a document that cannot load says why, with *Retry*; it said "Loading document..."
    forever;
  - a link from the Quote Board's *Go to source*, the Reconciliation grid or Search opens a
    document at the passage, selected, clearing a search or the quoted-only filter that hides
    it; it opened at the top. A link to a passage that has since been merged or split says it
    is not shown. A note's link, from Search or from Memos & Notes, still opens the document at
    the top (#1846). (#1727, #1728)
- ***Jump to uncoded* says what it checked.** Under a filter or a search, or in Text
  Coding with only some texts loaded, it said everything was coded; it now says, for
  example, *No uncoded participant segments match the filter; 23 are hidden by it.*
  (#1747)
- **Horizontal bar charts name every category;** some went unnamed, often the rare ones.
  (#1734)
- **The saturation curve's *Chart N* is its own number of sources,** in the Qualitative
  view and on the Canvas; it showed the previous chart's count, or nothing. (#1756)
- **A joint display names the dataset when two datasets have a variable of the same
  name:** *Compare groups by* reads, for example, *School (nominal) — Teachers*, and *Also
  show* *School — Teachers*, so a chosen *School* can be told from the others once the list
  is closed. (#1777)
- **Observations:**
  - under a search, *Merge with Next* / *Previous* is unavailable when the clip it would
    merge with is hidden by the search, and says so; it merged the hidden clip;
  - in Observation Import, a name changed after *Preview clips* is kept;
  - a link to a clip — a search result, a quote's *Go to source*, a note — selects the
    clip when the observation's recording is not on this computer (a project file
    exported without its recordings arrives so); it did nothing. (#1746, #1752, #1822)
- **Export dialog:**
  - *Quotes* follows *Full Export (Excel)* like the other sheets, and with only *Quotes*
    ticked *Export Selected* writes the file; it did nothing;
  - *Code matrix* or *Co-occurrence* alone, on a project with no codes or nothing for
    the matrix to count, says why, instead of an error or a file holding only its
    *Scope* sheet;
  - on a project with no datasets, *Datasets Excel* and *R Data Export* are unavailable
    and say why;
  - *Export Project (.mmproject)* waits while the size of the project's recordings is
    checked, and if that check fails it still offers *Include recordings & media*, with
    the size not known; it exported the recordings, with no box to leave them out;
  - the workbook's *Ratings* sheet is left out with *Coded data*; on a project with a
    rating scale it was in every workbook, whichever sheets were ticked, and *Coded data*
    now says that it also writes the *Ratings* sheet. (#1751, #1764, #1813)
- **Restoring a backup turns blind mode back on in every project.** A reveal of
  colleagues' work made before the restore could carry over to a project of the restored
  backup, showing its colleagues' coding with no reveal on its record. Reveal again to see
  it; that reveal is recorded. (#1813)
- **Search:** *Quoted only* is unavailable while no kind it narrows (passages, survey
  answers) is ticked; the filters hidden while an operator such as `segments:` is typed
  no longer narrow the results; and the last kind left ticked says it must stay. (#1764)
- **Settings:** the video option beside *Backup now* reads *Include video in the
  download*; it applies only to *Download Backup*. (#1764)
- **Missing values:** the *Filter values…* box under *Or pick an observed value* stays
  while you type, and says when nothing matches; it disappeared, with what was typed.
  (#1749)
- **Coding workbenches:**
  - in a conversation, unticking a speaker now hides them; it showed only that speaker.
    The last speaker shown cannot be unticked;
  - in a document, *Add Memo* in the code panel opens the Memos panel to show its form;
  - a note on a passage that has since been merged or split no longer selects that hidden
    passage when clicked, in a conversation or a document; it says the passage is not
    shown. A code shortcut pressed next coded the hidden passage, where nobody could see
    it, and the engine now refuses a coding on such a passage;
  - a link to a passage or clip that has since been merged or split — a search result, a
    quote's *Go to source*, a note's link — says it is not shown, in a conversation or an
    observation; it opened with nothing selected and nothing said. In a conversation or an
    observation already open, a further link now opens its passage or clip (after the first
    link, later ones did nothing);
  - *Add Note to Quoted Segment* with the Notes panel closed opens it and links the note
    to the quote. The note was saved linked to nothing;
  - in Text Coding, a row menu's *Apply Code* acts on that row;
  - a document or observation search that matches nothing says so, with *Clear*;
  - a frozen observation's clip start and end times are read-only and say why;
  - *Theater* makes the video larger; at some window sizes it made it smaller;
  - Text Coding's *Demographics* and *Other texts* are unavailable, and say why, when
    there is nothing to add. (#1760, #1775, #1819, #1820, #1841, #1848)
- **List pages and Memos & Notes:**
  - a list's sort is offered only when the list holds two or more items, and *Most* /
    *Least coded* read "(all equal)" while every item ties;
  - the Participants page offers *No linked sources* only when it would narrow the list;
  - a Notes chip for a kind with no notes says so and offers *Show all N notes*;
  - an archived note is marked and can be restored from Memos & Notes; there was no way to
    bring one back. One whose passage was merged or split since stays on that passage, shows on
    it again if the merge or split is undone, and the message says so — so a participant's
    withdrawal still counts it among the notes to review;
  - a note can be written on a quote whose earlier note was archived. It failed with
    *Something went wrong* every time; the new note takes the quote, and the archived one
    stays under *Archived* as a note on the passage;
  - in Text Coding, undoing *Delete note* brings the same note back, and redoing it deletes it
    again. The undo wrote a copy, which a redo left in place;
  - the engine no longer lets a note be attached to a passage outside the note's own
    conversation, document or observation, which no screen asks for but a direct request
    could — another project's passage included;
  - a memo group's or type's focus is named *Focus on…*, and dims the rest, headers
    included;
  - a note's name chip focuses that speaker or record, not the whole conversation, and is
    named for what it does (*Focus on notes about …*), as is the kind chip beside it (*Focus on
    Conversation notes*), which also says when that focus is on;
  - withdrawing a participant: the confirmation's details name *Downloaded* backups among
    those replaced over time (they named only *Automatic* and *On quit*), and when Mixed
    Measures does not answer, the failure says the change may not have been saved
    instead of *Nothing was changed*, since the withdrawal may have finished. (#1761, #1803,
    #1804, #1805, #1812, #1842)
- **Canvas:**
  - a change made from a dialog or a joint display's own buttons — the display's builder,
    *Save meta-inference*, a fit — is saved even when you leave the Writing view, open the
    Spatial view or follow a link within a few seconds. It was saved about 3 seconds after the
    change, and lost if the view closed first;
  - a deleted section brought back by Undo after a participant's withdrawal comes back
    with its joint displays' "numbers moved" records cleared, as the withdrawal cleared
    every other display's; they still held that person's figures;
  - restoring a snapshot shows the restored writing at once. The Writing view kept the
    text from before the restore, and the next keystroke saved it over the restored
    section, and on a canvas with several sections sometimes into a different one. Changes not
    yet saved when you restore are kept in the automatic *Pre-restore* snapshot. A restore
    also clears the canvas's undo history, and says so: *Undo* after a restore could delete
    a different section than the one it named;
  - to a screen reader, each Outline item names its section, what its *Q* and *N* marks
    show and how many materials it holds; it read the letters, the number and the quote
    previews as one name. *Hide color bars* keeps its name and reads as pressed while the
    bars are hidden; it read *Show color bars* then. (#1759, #1806, #1807, #1815, #1835,
    #1839)
- **Qualitative views now follow the page's own controls:**
  - the Quote Board follows the *Coding layer* and the coder filter: each quote's codes,
    the group it sits under, what its code filter finds and the codes in its *Export
    CSV* are the chosen layer's and coders' (a quote nobody in view coded sits under
    *Uncoded*). On the default *Coders* layer it no longer mixes in the consensus layer's
    codes or a model's. Where your own coding is not on the board (another layer, or a
    filter without you), its codes can be read but not changed there;
  - *Hide from Board* lists only the codes a quote on the board carries;
  - Co-occurrence counts the codes ticked in the Lens (every code when none is ticked),
    on screen and in its CSV, and asks for a second code when one is ticked. A
    co-occurrence chart already on a Canvas keeps showing every code; one added from now
    on follows its ticks;
  - Content › *By Source* shows the codes ticked in the Lens and follows the coder
    filter, and says so when no code is ticked. The participant filter does not apply
    to it, and it now says that too. It does not yet follow the *Coding layer* (#1602);
  - in blind mode, the *Machine* layer shows the model's coding, on every view and in
    Text Coding's *Cross-Analysis*; it showed none, because each view asked for your own
    coding within the model's. Colleagues' coding stays hidden, and the note that a view
    counts only your own coding no longer shows on the *Consensus* and *Machine* layers,
    where it was not true. (#1758, #1814, #1817)
- **Chart options that now do what they say:**
  - *Color palette* sets the colour of an ungrouped vertical bar chart and line chart
    (both always drew blue, which the default palette still gives);
  - *Data labels* appear on a grouped vertical bar chart;
  - a heatmap's cell numbers follow the *Data* font size, not the *Label* size (a
    saved heatmap whose *Label* size was changed to resize its numbers now needs the
    *Data* size set instead);
  - the Qualitative bar chart's *Sort* orders its codes under *Group by* too;
  - a Frequency Table under *Variable sort* keeps its cumulative columns and orders
    its groups;
  - the note under a chart says per-variable sample sizes are shown only when they
    are;
  - a link that asks for a Group Aggregate grouped by a variable now draws the chart
    and drops the grouping, instead of showing an error. (#1750, #1757)
- **Import wizards no longer offer a choice that cannot act on the file in hand:**
  - *Import codings* says when the project has no text column to put codings on,
    instead of opening an empty list;
  - *Import Dataset* is unavailable when every column is skipped, and says why; and
    unticking a column it skipped as survey-platform metadata now keeps it — it was
    still left out of the import;
  - *Append records*: changing the file encoding after a file was refused reads it
    again, and the *Windows-1252* choice now works — since 1.0 it had been refused as
    unsupported. (#1763)
- **The arrow keys in a small switch move keyboard focus with the choice** — the
  Qualitative page's *Coding layer*, Memos & Notes' *Memos / Both / Notes*, the Codebook
  toolbar and the rest. Focus stayed on the option you left (on Memos & Notes it moved to
  the panel below), so a screen reader announced nothing. The Export dialog's sheet list
  toggle is named *Full Export sheets* whether it is open or closed. (#1838, #1842)
- **A link, bookmark or reload that opens the Qualitative page on the *Consensus* or
  *Machine* layer stays on that layer.** It was switched to *Coders* before the page had
  checked whether the layer was there. If the check cannot be made, the page keeps the
  layer; on *Consensus* it also says *Could not check the consensus layer*. (#1791)
- **More controls act where they are offered, or say why they cannot:**
  - in the Qualitative view's *Exports*, *Comparison CSV* says it needs a *Compare By*
    variable and can be reached with Tab; it was unavailable with no reason;
  - on a Canvas in the Spatial view, *Hide color bars* and *Outline* say they work in the
    Writing view (they changed nothing in Spatial), and the outline is hidden there until
    you return. The Spatial view's own *Materials* toggle is now named *Previews*, and
    says when no section has a material to preview;
  - in the Variables view, the type filter lists only the types the dataset has, with a
    count each. A variable the filter hides leaves the selection that *Change* acts on,
    the panel says when the variable open in it is hidden by the filter, and a table with
    no variables says so;
  - a new rule over a variable whose every answer is counted as missing, or that has no
    answers yet, says there is nothing to map, and can no longer be saved empty;
  - *Flip Values* says when there is nothing to flip (fewer than two different values), and
    a mapping holding a value that is not a number now flips the rest and keeps that one;
    every flipped value came out blank;
  - *Show in participant profile* is no longer offered on an identifier column, which no
    profile shows;
  - in Variable Groups, pressing a dataset's colour dot while every dot is hidden now shows
    that dataset's colour, as its label says; it hid that colour instead, which stayed
    hidden when the colours were turned back on;
  - in the Codebook, *Move to…* is offered only when there is a category to move into,
    Esc cancels a move even when the tree does not have focus, and *Hide all codes in…* is offered
    only when it would hide a code;
  - the Ratings page shows its per-code buttons only when there are two or more codes to
    choose between;
  - in the Variables view, a formula save that fails says so once, in the engine's words
    or that Mixed Measures did not answer; it said it twice, and a lost connection as
    *Failed to fetch*. A formula's own errors still show in the dialog as you type. (#1759,
    #1762, #1765, #1811, #1842)

### Security

- **The app checks that it is talking to its own engine before it opens.** If another
  program on the computer answers at the address the app uses, the app says so and does
  not open its window, and it sends that program none of your data. (#1743)
- **A project file from someone else is checked before it can change anything:**
  - a `.mmproject` file holding a value this version does not recognise is refused
    whole, naming the value; for a copy of a project you already have, as soon as the
    file is chosen, before the steps of a merge or an overwrite. It used to import, after
    which the project list would not load and the project could not be deleted; an
    install that already imported such a file still needs a restore;
  - a project file can no longer make a document's *Original* view or a recording's
    playback read a file outside the app's data folder;
  - a project file, backup, Word document or Excel workbook is refused, reading no more
    of it than the app's limit, when a part is larger than that limit, claims to be smaller
    than it is, or is compressed in a way neither this app nor Word or Excel uses: such a
    file could make the engine take gigabytes of memory merely by being chosen. A file
    within the limits can still take many times its size in memory while it is checked
    (#1797);
  - a project file holding a number that is not finite (*Infinity*, *NaN*) is refused
    whole, naming the field. It used to import, after which that dataset's Data view
    would not load. (#1722, #1723, #1724, #1798)
- **The Docker Compose setup serves only the computer it runs on** (`127.0.0.1`); it
  published its port on every network. The desktop app is not affected. (#1740)
- **Settings says what encryption does not cover.** On an encrypted install, *Data
  protection* now says that imported documents and recordings, and the safety copies
  taken before a merge or an overwrite, are not encrypted; SECURITY.md and the README
  say the same. (#1739)
- **Release builds install pinned package versions, each checked against a recorded
  hash, and the release's tests run on the same versions;** the engine's packages used
  to be fetched afresh on the day of the build. The build no longer includes test tools.
  No package version changes in this release. (#1345)
- **Each file the release build makes, from this release on, carries a signed record of the
  build that made it** (a GitHub build attestation), so a download can be checked against
  the release's own build. The example's raw files, added to the release page by hand,
  carry none. This is the first part of #1744.

## [1.7.0] - 2026-11-19

### Upgrade notes

- **The first start strips old edit wording that deleted sources left in the audit trail.**
  Before this release, deleting a conversation, dataset, record or column kept the old and
  new wording of every edit made to its turns and answers in the audit trail (and the Excel
  *Audit Trail* sheet), where a later withdrawal could not reach it. The first start removes
  that wording; each entry stays, marked as from a deleted source, so the trail still shows
  that an edit happened. On an install whose database is not encrypted, the removed wording
  can stay in the file's unused space, and in backups taken later, until it is written over
  (#1686). (#1546)
- **Project files saved by this version open only in this version or later.** The `.mmproject`
  format moves to version 8 for the joint display. Mixed Measures 1.6.0 and earlier refuse such
  a file with a message rather than importing it without the display; files from earlier
  versions still open here, so a team that shares project files should update together. After
  updating, the database cannot be opened by 1.6.0 either: reinstalling 1.6.0 shows a message
  asking for the newest version, and changes nothing. It refuses a `.mmbackup` made by this
  version the same way.
- **The first start upgrades the record of each withdrawal made on this computer in an earlier
  version.** From the participant's ID, which the audit trail keeps, it adds what this version
  remembers: the ID with its accents encoded either way, and the ID as a name in other capitals
  or spacing. A withdrawal made before 1.5.8, which kept no record, gains one from its ID, so a
  later import or link leaves that ID out. If the project holds someone under that ID again, a
  merge, a *Duplicate* or a copy for coding of it stops and asks you to withdraw them: do so if
  it is the same person, or give someone else who has that ID another one. The other names an
  earlier withdrawal kept are still recognised only as they were written, since the audit trail
  does not hold them, and a withdrawal that arrived in a merged project file is not upgraded.
  (#1605)
- **The first start rebuilds ten tables so that a deleted item's number is never given to a
  new one, and adds one index to your codings.** On a test project with 1.2 million interview
  turns the first nine tables added about 4 seconds to that start, or about 11 seconds for an
  encrypted database; the tenth holds the variable groups; the index adds about 3 seconds more
  (about 8.5 encrypted). Numbers the audit trail recorded before the update are protected too;
  a number it never recorded — a saved result's, or that of a variable deleted with its
  dataset — can be given out once more. (#1639, #1678, #1617)
- 🔴 **A code-by-group comparison of three or more groups can show different p-values and
  stars.** Where 1.6.0 fell back to a simulated p-value (five groups of about 18 participants,
  for example), the test is now exact, so the p-values, the adjusted p-values and the stars on
  the Comparisons table, its CSV and its Canvas embed can differ — adjusted p-values usually
  fall — and the CSV's *Test Method* and *Can reach significance* columns change with them. A
  comparison already on a Canvas says its figures changed. (#1548)
- 🔴 **The saturation curve counts only the sources selected.** With interviews selected, 1.6.0's
  curve also counted every document and clip in the project, so the same selection can now
  draw fewer sources and a different plateau. A saturation chart on a Canvas says so until it is
  marked as reviewed. (#1544)
- **The Q–Q plot leaves out a group with one value**, as the tests beside it do, so its points
  and its straightness figure can differ from 1.6.0's on the same data. (#1549)
- **The R script prints numbers 1.6.0's did not.** An ordinal or yes/no variable holding a code
  its labels never named now keeps that code as a factor level, so the script's frequencies,
  means, groups and tests over it match the app (a 1.6.0 script dropped those answers). A saved
  mean or count grouped in the app now prints one row per group, where 1.6.0 printed one overall
  figure under its heading. A script of your own that reads the factor's `levels()` or the
  printed output will see the change. (#1677, #1636)
- **The code-by-group comparison CSV can start with a line about participants with no coding**,
  after the scope line when there is one and before the column headings. A script that reads
  the headings from a fixed line needs to skip it. (#1626)
- **While blind, rating scores leave your analyses and files.** When your colleagues' coding is
  hidden and the participant table holds their ratings, a score is left out of every chart,
  test and file it reached in 1.6.0, so a figure over several variables that included one —
  Data Quality's overall missing share, a comparison's or correlation's Bonferroni threshold —
  is worked out over the rest, and the datasets workbook and the R export no longer carry the
  score columns or the metrics and variable groups built on them. The comparison, correlation,
  scatter and record-by-variable CSVs downloaded while blind now end their name with your name,
  as the other blind files do. (#1608, #1615)

### Added

- **Joint displays: the strands of a study side by side, construct by construct, across groups
  of participants.** Type `/` in a Canvas section and choose *Joint display*. The builder asks for
  a title, the variable whose values form the groups (*Compare groups by*: any ordinal, nominal,
  binary or demographic variable of a dataset linked to participants) and the constructs — each
  one idea measured more than one way. A construct binds codes or variables from up to four
  strands: codes over the conversations and documents you choose, survey variables, survey
  comments (codes on the answers to the open-text questions you choose) and observation codes. In
  each group a coded cell counts participants: those with a coded passage out of those with
  material in the chosen sources (interviewer turns left out), or, for survey comments, those
  whose answer carries the code out of those who answered. A survey cell gives the mean (SD) and
  n, or the categories present, and a rated code the mean of the group's participant scores,
  shown once per construct as *Rated*. Observations are not linked to participants, so an
  observation strand is drawn once across the groups: the observations with a coded clip and the
  coded share of observed time. A construct can also stand beside a saved comparison,
  cross-tabulation or summary whose rows are another unit (students by school, say), with that
  result's own table. With two groups each difference is stated — Cohen's d with its interval for
  a survey variable, percentage points for a coded count, with an interval only if you ask — and
  no significance test; a strand that formed the groups is marked and gets none. Each group's
  heading gives its size and how many of its participants have no coding yet. The numbers are
  live: they follow your coding and data.
- **Reading a joint display, and writing on it.** The *Compact* view is a table to scan; open a
  construct for its differences, quotes, fit and meta-inference. The *Report* view is the table
  as the exports print it, every construct open, with a short note under it and the full
  definitions under *Definitions*. For each pair of strands you record the fit — confirmation,
  expansion, discordance or silence (Fetters, Curry & Creswell 2013), or Farmer et al.'s
  agreement, partial agreement, silence or dissonance — and for each strand whether it covers the
  construct or is silent. The app never suggests a fit; it marks a strand that binds nothing
  usable on the construct as *Not measured*, and says why. A meta-inference keeps who wrote it,
  when, an optional type (global or specific, and one of five kinds after Younas et al. 2025) and
  the numbers as they stood: if they move, the construct says *numbers moved* and lists what
  changed until you accept the new numbers. *Pin a quote* offers one group's own coded passages
  and survey answers; a pin is saved as a quote (so it is on the Quote Board too), takes a role —
  typical, illustrative, or discrepant with a line saying why it is there — and is attributed by
  participant identifier, speaker label, source or nothing, optionally with a participant
  variable beside it. *Open the case view* lists each participant's group, codes and variables
  for a construct: state a rule, and add or remove cases that don't fit, each with a reason. The
  app never decides which cases don't fit, and the files print the rule, its count and the cases
  you added or removed, never the people the rule selected.
- **Joint displays in files and copies, and when the project changes under them.** The Word,
  Markdown, HTML and Print / PDF exports print each display as its Report view shows it, and a
  display travels in a project file (see *Upgrade notes*). A copy made by pasting, dragging,
  *Duplicate canvas* or a project import is a display of its own. A code, variable, source, saved
  result or quote deleted from the project is shown as no longer in it, never as the next one
  made, and deleting a variable or a dataset says so before you confirm. A code merged away or
  made inactive in the codebook is left out of the numbers, as on every analysis screen, and the
  row names where its coding went. Changing the grouping variable or a survey strand's dataset,
  or removing a strand that recorded fits, asks first; a regroup clears nothing, and quotes
  pinned under groups the display no longer has are counted and named. A canvas with several
  displays computes them one at a time, and one that is waiting says it may be.
- **Blind mode, withdrawals and deletes reach joint displays.** While your colleagues' coding is
  hidden, a display counts and rates only your coding, names no colleague (their meta-inference
  reads "A colleague"), leaves out a survey row over a rating score and a score beside its
  quotes, and will not group by a variable worked out from participant scores, saying why; its
  files say they were made in blind mode. The note that numbers moved compares only numbers read
  under the same coder view. A participant's withdrawal removes their words from a pinned quote
  as from any quote, with the line written beside it; takes them off every list of cases that
  don't fit, with its reason; and clears the numbers saved with every meta-inference, keeping the
  date and saying why. Its confirmation says how many saved sets of numbers it clears. Deleting a
  participant's record also takes them off those lists, so the Participants page's button now
  reads *Delete …'s participant record but keep their data* (it read *…record only*). A display
  the withdrawal or the delete cannot read stops it before anything changes, and names it.

### Changed

- **Deleting a conversation, dataset, record or column removes the wording its edits left in
  the audit trail.** The entries stay, marked as from a deleted source. (#1546)
- **The withdrawal confirmation is shorter.** It keeps on screen what is removed, what stays,
  which copies still hold the person's data and what you must still search for yourself; where
  the update copies are, which backups are replaced over time and what the withdrawal's record
  recognises are under *Where the copies are, and what the record recognises*, closed each time
  it opens.

### Fixed

- **A deleted item's number is never given to the next one made.** When the newest
  conversation, document, observation, dataset, variable, code, quote, saved result or
  participant was deleted, the next one made took its number, so anything still holding the old
  number named the new one: a memo written on a deleted conversation showed on the next
  conversation imported, under its name. Deleted numbers are now never reused (the memo itself
  still stays, pointing at nothing, #1192); the upgrade notes say what happens to numbers freed
  before the update. (#1639)
- **A chart saved over a variable group no longer shows another group under its name once that
  group is deleted.** A deleted variable group's number could be given to the next group made,
  so the chart drew the new group's numbers. Variable groups now never reuse a number either; a
  chart imported from a project file can still name another group by a deleted one's number
  (#1620). (#1678)
- **A canvas copy a withdrawal cannot read now stops it before you confirm, and before its
  backup.** Before, the withdrawal took its full backup — which is never rotated away — and only
  then refused, naming the section or snapshot. Now the participant panel's *If this person
  withdraws* and the withdrawal confirmation say so as they open, naming the copy and its canvas
  (for example *the canvas snapshot “Before the cleanup” of “Write-up”*); *Back up and remove*
  stays unavailable, and nothing is backed up or removed. (#1676, #1667)
- **The R script now counts an ordinal or yes/no variable's undeclared codes as the app does.**
  A stored code the variable's labels never named became missing in R while the app counted it,
  so the script's frequencies, means and per-group rows disagreed with the app. An answer with
  no number at all still cannot travel in the script's data file, so the script names those
  answers, and a test grouped by such a variable no longer claims to match the app's groups.
  (#1677)
- **A withdrawal no longer strips another person's edit history or blanks another
  participant's canvas quote** when one of the withdrawn person's turns or answers had
  taken the number of a turn or answer deleted earlier — after an Unmerge, or after a
  conversation was deleted and another imported. (#1547)
- **A withdrawal now says how many quotes on a canvas it cannot place, and where they
  are.** A canvas quote keeps its words after the conversation or dataset it came from is
  deleted, and nothing in it says whose words they are, so a withdrawal cannot tell whether
  they are the person's and leaves it. The participant panel's *If this person withdraws* and
  the withdrawal confirmation now count those quotes and name the canvas sections and
  snapshots that hold them, so they can be read by hand, and the note after the withdrawal
  counts them. Before, they stayed without a word. The confirmation's line for a document about
  the person also counts its passages quoted on a canvas, which stay with it. (#1546, #1702)
- **The saturation curve counts the sources you selected.** With interviews selected it
  still counted every document and clip in the project; it now counts exactly the
  interviews, documents and clips selected, says so when the selection holds none of them
  (survey questions alone), and says that survey answers are not part of the curve. A
  saturation chart already on a Canvas says that an update changed which sources it counts,
  until you mark it as reviewed. (#1544)
- **With colleagues' coding shown, a code chip offers Remove code only on a code you
  applied.** On a colleague's chip — on the coding pages, the By Source and By Code lists
  and the Quote Board — it could only remove your own coding of that code: where you had not
  applied it, it did nothing and said nothing, and its Undo could add the code as yours. In
  the **+ Add code** list, a code only a colleague applied is no longer marked as already
  applied, so you can apply it yourself; Text Coding's code panel no longer marks it as
  applied either (pressing it applied the code as yours, and the mark stayed as it was). In
  blind mode neither marks codes your colleagues applied. (#1592, #1692)
- **Comparing codes by group on a very large project takes less than half the time, and the
  page no longer gives up after 30 seconds.** On a test project with 1.2 million interview
  turns the comparison took about 48 seconds; the page stopped waiting at 30 and asked
  again, so the work was done twice and never shown. It now takes about 21 seconds, and the
  page waits for it as it does for an export. A project with more than 250,000 survey rows
  linked to participants can now be compared (it would have failed). (#1548)
- **Comparisons of three or more groups use the exact test at ordinary group sizes.** With
  five groups of about 18 participants, the code-by-group comparison fell back to a
  simulated p-value, which cannot go below 0.0001, although every table could be counted.
  It now counts them, so the p-value is exact, the correction can use it fully, and the
  table can say whether the code could ever reach significance. A comparison with very many
  possible tables — six or more groups of a dozen, say — still uses the seeded simulation, and
  the method note says so. (#1548)
- **The effect column of the code comparison reads true.** An effect of exactly 0 shows as
  0.00, not a dash. An odds ratio below 1 is badged and sorted by its size (0.25 is as
  large as 4). Where nobody, or everybody, in one group used the code, the odds ratio shows
  "—" with the reason under the table, whichever group it is; before, it showed a dash with
  no reason, or 0.00 read as a dash. (#1549)
- **The Q–Q plot beside a group comparison shows the groups its tests use.** A group with
  one value is left out of the F, Welch and Levene tests; the plot now leaves it out too and
  names it. (#1549)
- **A withdrawal now removes a Canvas quote taken across an undone merge even when one of
  the two turns was edited afterwards.** Once a merge was undone, a quote spanning the point
  where the two turns joined was found by putting the turns back together; it used their
  words as they read now, so after a fix to either turn — a typo, say — the words no longer
  lined up and the quote stayed on the Canvas, in its snapshots and in its exports. A
  withdrawal now uses each turn's words as they were when the merge was made. (#1552)
- **A withdrawal no longer removes a Canvas quote of two other people's words from an
  undone merge.** When three or more turns had been merged and the merge was later undone,
  a quote taken across the point where two other speakers' turns joined was removed when a
  third person in that merge withdrew, as if it held their words. It now stays, unless the
  merged turn was edited before the merge was undone: an edited merged turn does not show whose
  words sit where, so such a quote is still removed. A quote that reaches the withdrawn
  person's own words is removed as before. (#1613)
- **While blind, participant rating scores are hidden from you, and so is everything worked out
  from them.** A participant score combines every coder's ratings, so with two coders it showed
  what a colleague had rated — in the participant table, and in any chart, test, correlation,
  cross-tab, Data Quality summary or group made from one. 1.6.0 said blind coding reaches the
  files; these scores were missed. While your colleagues' coding is hidden and the table holds
  their ratings:
  - the Data view hides the table's rating columns and any variable group's score built on one,
    and says how many; a participant's profile leaves them out, and so do the other answers Text
    Coding shows beside each response, which say so; *Refresh scores* says only that it ran;
  - the Quantitative page leaves a score out of its charts, tests and downloads and says how
    many it left out; its variable list hides scores and says how many, a "group by" menu shows
    one greyed out with the reason, and a saved test over one says it is hidden; Canvas charts
    over a score leave it out too;
  - a variable worked out from participant scores (a score band, say) no longer forms groups or
    filters on the Qualitative page or in a Canvas chart of coding, and no longer filters,
    cross-tabulates or groups code density in Text Coding's Cross-analysis; each says why.
    Before, a filter such as "score at least 3" showed who passed on every coder's ratings, and
    "above its mean" printed the mean;
  - the Variables view's observed values and a new computed variable's preview no longer show a
    score's values;
  - the datasets workbook and the R export leave out the rating columns, the saved metrics built
    on them and any variable group holding one, with its scale score, and say so; the
    record-by-variable download leaves those metrics out too;
  - still to come: a Canvas chart's Word export says only that its data is unavailable (#1637),
    and a chart saved with a participant filter chosen from a rating score still shows the
    people that filter picked. (#1608, #1615, #1675)
- **A withdrawn participant is recognised when a transcript writes their name with different
  capitals or spacing, or with its accents encoded differently.** Before, `MARÍA LÓPEZ`,
  `maría lópez`, or the same name with its accents encoded the way some Mac and transcription
  tools write them (it looks identical), made them a participant again with no warning. The
  import now leaves such a speaker unlinked, like an exact match, and its warning says when
  capitals or spacing were ignored. A name with different accents (`Maria`, `María`) is still
  someone else's. Their ID is now recognised with its accents encoded either way when records
  are linked, a participant is added by hand or a project file is imported; its capitals
  still count, since `P01` and `p01` can be two people. (#1605)
- **A withdrawal now also names two more kinds of copy that still hold the person's data.** The
  withdrawal confirmation and the participant page listed backups, safety copies and exported
  files, and the note after it backups only, but none named a project duplicated from this one
  before the withdrawal — which keeps everything about the person — or the copy of the whole
  database taken before each update, kept in the backup folder that Settings does not list. All
  three now name both. The confirmation and the note after it also name the other projects here
  that hold a participant with the same ID, marking a copy of this project, and say how many
  update copies there are and in which folder. The confirmation's line about the withdrawal's
  own record now says that the audit trail records the withdrawal under the person's ID. (#1606)
- **Seven links that asked for a new tab now open in the desktop app.** A participant's
  conversation, document and dataset on the Participants page, the dataset in its record picker,
  a note's source in Memos & Notes, and two in the Quantitative page's variable picker asked for a
  new tab, which the desktop app does not open, so clicking them did nothing. They now open in the
  same window, and the five whose names said "in new tab" no longer say it. The desktop app has no
  Back button yet (#1628), so the page you leave is not kept. On the Variable Groups page, the
  *Open in Dataset View* link shown when a swap is blocked now reads *Open in the Data view* and no
  longer reloads the whole app. (#1625)
- **The code-by-group comparison now says how many participants have no coding.** A
  participant with material in the sources compared but no coding there counts as not using any
  code, so while coding is in progress every share is too low, and a group coded less far looks
  as if it uses codes less. In the comparison table each group's heading now gives the count when
  there are any, and a note under the table says what it means; the CSV, a Canvas table of the
  comparison and the Canvas export say it too (the bar chart does not yet). In blind mode or with
  a coder filter it counts the coding of the coders shown. The shares and the test are
  unchanged. (#1626)
- **Undoing a section delete on the Canvas brings the whole section back.** Ctrl+Z used to bring
  back only the section's name and colour, at the end of the canvas: its writing, its quotes and
  charts, its description, its place and its links were gone, and the sections nested under it
  stayed un-nested. The undo now puts it all back where it was. If the canvas has changed since —
  the section it was nested under was deleted, say — it restores what still fits and says what it
  could not. After a participant is withdrawn, a deleted section that holds quotes can no longer
  be brought back, and the undo says why. The delete confirmation no longer says the materials
  will be permanently deleted: they stay in your project (a callout goes with its section), and
  the delete can be undone while you stay on the Canvas page. (#1301)
- **Inserting two materials in a row keeps both.** The second insert used to replace the
  first, and so did typing right after an insert, inserting while an embed was selected, or
  pasting a second image. An insert now never replaces an embed, and the cursor ends after
  it. (#1341)
- **The Markdown export keeps a quote's paragraphs inside the quote.** Text went into the
  file unescaped, so Markdown read people's words as formatting: a participant's second
  paragraph printed outside their quote, as if the researcher had written it; a line
  starting `2020.` became a numbered list; a `|` split a table column; and typed link
  syntax could make a working link. Text is now made safe as it enters the file, with a
  backslash only where Markdown would misread it, so the raw file stays readable. A quote's
  attribution and tag sit on their own lines inside it. The HTML and PDF exports, which ran a
  quote's paragraphs into one, now keep them as paragraphs too. (#1422)
- **@mentions and line breaks are no longer lost from Canvas exports.** An `@mention` and a
  Shift+Enter line break vanished from all four formats ("as  shows", "line oneline two").
  They now print as they read on screen, and searching the canvas finds a mention once its
  section has been saved again. (#1457)
- **The Word export keeps lists, block quotes and links.** It ran a nested list into the item
  above it and an item's or a block quote's paragraphs together, dropped bold and italic inside
  them, dropped a Canvas quote or chart placed inside a list or a block quote, counted every
  numbered list in the document as one, and turned links into underlined words that went nowhere.
  Lists, nested lists, block quotes, numbering, underline and links now come through as written,
  each numbered list counting from its own first number (in every format). A chart's note now
  prints under its table in Word too. (#1458, #1420)
- **The comparison table in a Canvas export now has the comparison table's columns from the
  screen.** It printed the test's internal name (`kruskal_wallis = 48.557`), each group's mean
  where the table on screen shows medians under a rank test, a p of `0.0000`, and no effect size.
  It now has the screen's columns — the medians under a rank test, the test with its degrees of
  freedom, the p as shown, and the effect size with its interval where it has one — for every
  comparison figure. Under a rank test, the *Dumbbell* and *Grouped* figures still draw means
  (#1635). On screen, the two-group tooltip now names the test that ran (it said `t(1.0)` for an
  ANOVA), and under a rank test the two-group columns are headed *Test*, not *Difference*.
  (#1423, #1424)
- **The R script computes a grouped saved mean or count for each group.** A saved metric the
  app shows per group — a mean by team, say, or counts by site — was written into the R script
  as one overall mean or table under the metric's heading, so the script printed a number the
  app never showed. It now prints the mean and SD (or the counts) for each of the app's groups,
  in the app's order, leaving out a record with no group as the app does. A metric over a
  variable group still prints its overall number, and now says so; a metric grouped by a
  variable the export does not carry is skipped with a reason. A saved proportion is not yet
  written into the script, grouped or not (#1662). (#1636)
- **The By Code list marks an answer counted as no response.** A coded survey answer that
  the project counts as no response ("N/A", say) is listed under its code, and counted in
  the code's total above the list, but left out of the Descriptives table's shares. It now
  reads *Counted as no response*, so the two counts no longer differ without a reason. (#1640)

### Security

- **Moved the desktop app to Electron 44.11.2** (from 44.9.3). It fixes a Chromium bug in
  reading XML (CVE-2026-125350) that attackers were already exploiting, stops trusting
  certificates issued by eMudhra's revoked intermediates, which someone intercepting your
  network could otherwise use against the update check, and carries the 44 line's fixes up to
  44.11.2.

## [1.6.0] - 2026-11-08

### Upgrade notes

- **Your database is upgraded on first launch, and a copy of it is taken first.** The
  upgrade adds one index to your codings and queues the consensus of grouped turns for a
  recompute (below); it changes none of your coding, and while it runs the start-up
  screen says it is updating your data for this version. The copy is written to
  your backup folder before anything changes, so the first launch needs free disk space
  about the size of your database and takes longer than usual on a large one (about half
  a minute in all on a 1.4 GB test database with 3.6 million codings). Only the five most
  recent of these pre-update copies are kept; for a copy you control, use *Backup now*
  under Settings › Backup & Data before updating.
- **Once 1.6.0 has opened your data, 1.5.8 cannot.** Started again on it, 1.5.8 stops with
  a message that a newer version updated the data and that nothing was changed, and it
  refuses a `.mmbackup` made by 1.6.0 the same way. **`.mmproject` files are unchanged**
  (still format 7), so the two versions open each other's — but 1.5.8 ignores the names a
  1.6.0 withdrawal remembers and does not stop the merge described under *Fixed*. A team
  that shares project files should update together. (#1470, #1472)
- **Numbers change on the same data.** This release corrects how several results are
  counted, so a figure you reported from 1.5.8 can differ; each entry below says which way.
  - The code-by-group comparison counts participants, not passages, and adjusts its p
    across the codes tested — expect fewer stars. (#1323, #1297, #1298)
  - Reliability, the Model comparison and the R script's agreement figures change, in
    either direction, on any transcript coded by two or more people that has interviewer
    turns or grouped turns. A verdict now needs 18 passages, so one quoted from 1.5.8 can
    read "too few to judge" with no coding changed. (#1333, #1334, #1505)
  - The consensus layer changes on groups of turns whose coders coded different turns.
    The update recomputes it in the background after the first launch; the
    Reconciliation grid shows the new decision at once. (#1334, #1597)
  - Participant rating scores change where turns were grouped, and the update does not
    recompute them: in the dataset that holds them, right-click a score column and choose
    *Refresh scores*. (#1334)
  - Qualitative frequencies fall where a code was applied to a "no response" answer;
    "Unclear" and "Unsubstantive/Artifact" have no share of the coded total; co-occurrence
    counts fall on projects coded by more than one person or under a selection, and its N
    rises on projects with documents or clips. (#1526, #1529, #1335, #1527)
  - Under a participant filter, documents count only when linked to a selected
    participant and observation clips are left out; Text Coding's Cross-analysis with a
    filter on only some datasets compares only those datasets. (#1536, #1534)
  - A 2 × 2 cross-tabulation's χ² and V rise and its p falls; a group with one value
    leaves the post hoc table and the equal-variance check; some Mann–Whitney p-values
    change; intervals over a variable group's pooled answers usually widen; and an answer
    that differs from a scale label only in capitals or spaces counts under the label.
    (#1328, #1329, #1326, #1330, #1332)

  Most Canvas embeds placed before this update say once that their figures changed
  (saturation and Timeline embeds do not). **Export again any R script you rely on**: its
  numbers follow 1.6.0's.
- **Some files have a new layout; a script that reads them needs updating.**
  - The code-by-group Comparison CSV has four columns per group where it had two
    (participants who used the code, participants with material, the proportion,
    passages coded); with two groups, the difference's interval; and after the p, the
    adjusted p, whether the code could reach significance, and why a code was not tested.
    (#1323)
  - The group-comparison CSV has degrees-of-freedom columns beside the statistic, so *p*
    moves right (for Mann–Whitney it stays, and a *p method* column follows it), a last
    *Note* column, and a first line when groups are excluded. (#1543, #1326)
  - The Frequencies CSV is the Descriptives summary table: its columns, only the codes you
    selected, the largest count first, a *Totals* row, and up to three lines before its
    header. (#1528)
  - The Co-occurrence CSV opens with a line saying how its pairs are counted, with the
    header on line 2 (in R, `skip = 1`). (#1335, #1527)
  - Under a participant filter, a coder scope or the consensus layer, the Source Data and
    Comparison CSVs start with a scope line, and so does the Quote Board CSV under a filter
    or while blind. (#1545)
  - The Cross-analysis CSV has a *Base* block above its code frequencies, and *Not
    compared* and *Coders* rows when they apply. (#1534, #1531)
  - The analysis page's Segments CSV is named `_selection` by default and its rows follow
    the page; its columns are unchanged, so the coding import still reads it. (#1535)
  - The R script's agreement lines gain `reason=` and `irr_value=` before `name=`. (#1325)
  - In the Excel workbook, the Audit Trail gains a last *Coder* column and can hold more
    than 1,000 rows, the last one a sentence; unticking *Sources* now leaves that sheet
    out, so the sheets after it move up; and while blind a *Scope* sheet comes last.
    (#1532, #1534, #1530)
  - While blind, the workbook, the Study and Coded Segments CSVs, the R archive and the
    Text Coding CSV end their names with your name. (#1530, #1531)
- **The comparison table's p column now shows the adjusted p** (the raw p is in its
  tooltip), and with three or more groups the table has no χ² column. The Export dialog's
  *Summaries* box is now *Sources*. (#1323, #1534)
- **A project that took in a colleague's withdrawal through a merge in 1.5.8 now refuses
  every merge until you withdraw that participant in it.** In 1.5.8 such a project could
  already not be duplicated or copied; 1.6.0 says why at each of those doors and at the
  merge, and names the participants by your project's own IDs. Withdraw them on the
  Participants page, then merge or duplicate again. (#1470, #1552)
- **A withdrawal made before 1.6.0 remembers the participant's ID only**, not the names
  the project knew them by, so a transcript that names them by name can still link a
  speaker to a new participant. (#1472)

### Changed

- **The code-by-group comparison now counts participants, not passages, and its
  stars allow for testing many codes at once.** It used to count passages and test
  them as if each were independent, so one talkative participant could make a code
  look significant: in a test with no real difference between groups, nearly half of
  40 codes were starred. Each cell now says how many participants in the group used
  the code, out of those with material in what you compared (the n beside the group's
  name); the CSV gives the passage count beside it as a description, and passages are
  never tested. Two groups are compared with Fisher's exact test and three or more with
  an exact Freeman–Halton test (a seeded simulation when the groups are too large to
  count every table, which the method note then says), and the p-values are adjusted
  across the codes tested with a discrete Holm correction, which, unlike plain Holm,
  can still find a difference at the small group sizes qualitative studies have. The
  stars read the adjusted p; the raw p is in the p cell's tooltip, the CSV and Canvas
  exports. A code that cannot reach significance at your group sizes, whatever the
  data, is marked. Universal codes and codes nobody (or everybody) used keep their rows
  and are not tested. The method note says what was counted, how it was tested and
  adjusted, and that the tests are exploratory.
  **Every count, share, p-value and star in this comparison changes** — on screen, in
  its CSV and in Canvas embeds of it; recheck any you have reported. (#1323)
- **The comparison counts what you selected.** Selecting only open-text answers used
  to count every conversation instead, and documents linked to a participant were
  never counted. Selected answers and linked documents now count for their
  participant, an unselected kind of source is left out, and the comparison says
  what it counted and what it left out (observations have no participant link). The
  CSV now matches the screen, including when you choose to keep facilitator turns.
  (#1297, #1298)
- **A difference between two groups now comes with its interval.** With two groups,
  the comparison shows the difference in the share of participants who used each code
  with a 95% interval (Newcombe's method), on screen, in the CSV and in Canvas
  exports. Unlike the p-values beside it, the interval is not adjusted for the number
  of codes compared, and it says so. The CSV also says, per code, whether it could be
  starred at all at your group sizes, so an empty star column is not read as "no
  difference". A Canvas exported as Markdown now carries the comparison's method note
  under its table. (#1323)
- **Canvas embeds of the comparison now say when their figures change**, as most other
  chart embeds do (saturation and Timeline embeds do not yet). An embed placed before
  this update says once that the way the comparison is counted has changed, and what
  it now shows, until you mark it reviewed — so the new numbers never replace the old
  ones without a word. (#1323)
- **Reliability no longer counts interviewer turns.** Two coders who both leave an
  interviewer's questions uncoded agree on every one of them, so counting those turns
  raised agreement without saying anything about how well the coders agree. A turn
  by a speaker marked as a facilitator is now left out of κ, α and percent agreement
  — by the speaker's role, never because nobody coded it; a participant's turn that
  every coder left uncoded still counts. A sentence above the Reliability tab's table
  says so: how many facilitator turns it left out, whose they were, and which codes a
  coder applied to one anyway. Only speakers marked as facilitators are left out — at
  import that happens automatically only for labels like "Interviewer" or
  "Facilitator", so check that a "Moderator" is marked too (a turn's menu has *Mark as
  Facilitator*). The Model comparison and the R script count the same units and say
  so. (#1333)
- **A group of turns now counts once.** Grouped turns are coded as one unit, but
  reliability, the Model comparison, the R script and participants' rating scores
  counted each turn of a group separately, so one judgement counted as many times as
  the group had turns. A group is now one unit — in a score, one passage of each
  participant it contains — and a coder who gave a group two different ratings has
  no rating on it, where each turn's rating used to count on its own. Grouping,
  ungrouping or changing a speaker's role now marks participant scores out of date.
  The Reconciliation grid still lists interviewer turns, and says its count is not the
  Reliability tab's *Units*. **Reliability figures change** on any transcript coded by
  two or more people that has interviewer turns (coded or not) or grouped turns, and
  **participant scores change** wherever turns were grouped; recheck any you have
  reported. (#1334)
- **Consensus decides a group of turns once.** The consensus layer decided each turn
  of a group separately, so a group whose coders' codings sat on different turns (a
  coding made before the turns were grouped, a bulk apply, or a colleague's merged
  copy) could reach no consensus at all, or a different one on each turn. A group is now
  decided once and its consensus lands on every turn of it, interviewer turns
  included; a coder who gave the group two different ratings has no rating in its
  consensus median. Grouping or ungrouping turns now brings their consensus up to
  date. The Reconciliation grid decides the same way: a group is one row, *Group of N
  turns*, whose own-cell actions apply to the whole group, and a coder who rated the
  group's turns differently is flagged *Turns rated differently* until they rate it
  again. The update recomputes, in the background after its first launch, the
  consensus an earlier version saved on every group two or more people coded, so the
  other Analysis tabs and the grid agree. **The consensus layer can change** wherever
  grouped turns carry different codings; recheck consensus counts you have reported.
  (#1334, #1597)
- **Quotes may overlap and nest, and a turn that has them now reads correctly.** A
  quote inside another quote, or two quotes that cross, made the transcript draw the
  shared words twice — and a selection made later in that turn could land on other
  words than the ones you selected. Each word is now drawn once; words under two or
  more quotes are highlighted one step deeper, and hovering them names every quote
  that covers them, with its note. Hovering a quote's note no longer slips the note's
  words into the passage's text, where a selection or a screen reader met them. The
  turn's right-click menu lists its quotes in reading order, outer first, each named
  by its first and last words so two quotes that start alike can be told apart. If
  the passage on screen ever differs from its saved text, a selection there is refused
  with a message rather than saved on the wrong words. No number changes, but **a quote
  made in a turn that already had overlapping quotes, or while a quote's note was
  showing, may have been saved on other words** — check those quotes. (#1324)
- **A reliability figure over one passage is no longer shown, and a verdict needs
  enough passages.** Over a single passage coded by two people, α is 0 whenever they
  differ — by arithmetic, whatever the coding — so the first passage a team compared
  read "unreliable". κ and α are now undefined there, and the tab says why. Below 18
  passages coded by two or more people, the coefficient and its interval are still
  shown but carry no verdict ("reliable", "unreliable", or κ's bands): the row reads
  "too few to judge", its hover text says how many passages it has of the 18 a verdict
  needs, and a note below the table explains the floor, which is taken from the most
  lenient standard in Krippendorff's table of minimum sample sizes. This applies to the
  per-code, rating and code-set tables, the headline α and the Model comparison; an
  open-cut observation's unitizing α and time-binned κ keep their verdicts. An interval
  that comes out with no width (perfect agreement, or a coder who never varies) is no
  longer shown as a certainty either. No other coefficient's value changes. (#1505)
- **Two codes now co-occur only where one coder applied both.** With more than one
  coder, the co-occurrence matrix put every coder's codes for a passage together, so
  one coder's code beside a colleague's different code on the same passage counted as
  the two codes occurring together — a disagreement about the passage read as a
  relationship between the codes. On a test project coded by eleven people, 13 of 18
  co-occurring pairs existed only that way. A pair now counts on a passage only where
  one coder applied both codes there (at the source level, somewhere in the source);
  a passage counts once however many coders applied the pair. The diagonal — how many
  passages carry each code — is unchanged, so the matrix still agrees with the
  frequencies beside it. On a project coded by one person, and under the consensus
  layer, this rule changes nothing. The matrix's caption, the first line of its CSV,
  the Excel sheet and Canvas exports say the rule. **On projects coded by more than one
  person, co-occurrence counts fall**; recheck any you have reported. (#1335)
- **A 2 × 2 cross-tabulation's chi-square no longer applies Yates's correction, and
  Cramér's V comes from the uncorrected statistic.** Every package we checked
  computes V from the uncorrected chi-square; the app took it from the corrected one,
  which understated the association, and the corrected chi-square added nothing beside
  the Fisher's exact p the table already shows. **On 2 × 2 tables χ² and V rise and p
  falls** (Fisher's p does not change). So does a larger table on which only two
  answers on each side were chosen, which is tested as a 2 × 2; other tables do not
  change. The R script now matches and also prints Fisher's p on a 2 × 2. (#1328)
- **A comparison group with one person is shown but left out of the tests that need
  its spread, and says so.** Such a group used to show an SD of 0 and an interval of
  no width, its ANOVA left it out while the post hoc table beside it kept it, and the
  equal-variance check kept it as a perfect zero. The group now shows its n and mean
  with no SD or interval; ANOVA, the post hoc table, Welch's t and Levene's check all
  leave it out, and a line under the table names it. Mann–Whitney and Kruskal–Wallis,
  which rank every value, still include it. **The F does not change**; the post hoc
  table loses that group's pairs and the rest move slightly. An explicitly chosen
  t-test over three or more groups compares the first two that can be tested. The R
  script applies the same rule as it runs, and a comparison with a one-person group no
  longer stops the script. (#1329)
- **Mann–Whitney now chooses its p as R, jamovi and JASP do:** exact when both groups
  have fewer than 50 values and no value is tied, otherwise the normal approximation
  with a continuity correction. Before, the p was exact only when a group had 8 or
  fewer values. So two tie-free groups of 9 to 49 values now get the exact p (usually
  slightly smaller), and a tie-free group of 8 or fewer beside one of 50 or more now
  gets the approximation. Each p says which method produced it, on screen, in the CSV
  and in Canvas exports. **Tied data (most rating scales) do not change.** (#1326)
- **A variable group's intervals now count each record once.** A mean, proportion or
  frequency over a variable group pools every answer to its variables into one list,
  and its 95% interval treated each answer as a different person — so someone who
  answered four of the items counted four times, and the interval was too narrow (on a
  simulated four-item survey, a little over half as wide as it should be). The interval
  now counts each
  record once: for the mean, a t interval over records, which equals the interval on
  each record's average whenever everyone answered every item; for a proportion and
  each answer of a frequency, a Wilson interval on an effective sample size. The
  estimates do not change. The interval is labelled *over records*, the *n* reads "N
  values from M records", and the summary table's SE is the one over records.
  **These intervals usually widen** (a mean's can narrow where a record's answers to
  the items run in opposite directions), on screen, in the Excel workbook and in the R
  script, which now prints the same intervals for a pooled proportion and frequency;
  recheck any you have reported. (#1330)
- **An answer that differs from a scale label only in capitals or spaces is counted
  under the label.** A survey whose cells say "Strongly Agree" under a scale labelled
  "Strongly agree" was already scored as that answer, but frequency tables,
  cross-tabulations and groups counted it as a category of its own, after the scale.
  It is now counted under its label everywhere a category is formed — frequencies,
  cross-tabs, comparison groups, the qualitative comparison's participant groups and
  their filter, and the R script — while the data itself keeps the answer as typed.
  Answers in a variable without labels are unaffected. **Percentages, cross-tab counts
  and group sizes change where such answers exist.** (#1332)
- **The R script's Krippendorff's α now matches the app when every coder coded every
  passage.** The `irr` package's `kripp.alpha` miscounts complete data from three or
  more coders (it weights every pair of values as if there were two), so for that
  design the script printed a lower α than the app. The script now calls it through
  the package's missing-data route, which computes Krippendorff's own figure, for
  codes, ratings and code sets alike. Where the app reports no coefficient, the script
  now prints NA with the app's reason (too few passages, or nothing to agree about)
  and the package's own value beside it, instead of a number the app declines — for
  example α = 1 for a code nobody used. **The script's α changes for complete data
  from three or more coders**; the app's figures do not. (#1325)
- **The R script reproduces more of what the app shows.** A cross-tabulation with a
  declared answer nobody chose prints a chi-square (it printed NaN); means,
  frequencies, proportions and charts leave out the answers the analysis excluded,
  matched as the app matches them (ignoring capitals and surrounding spaces) — a chart
  now leaves them out of its percentages too; and the script's Mann–Whitney is the
  app's method. (#1326)
- **A code applied to an answer your project counts as no response no longer counts in
  the Descriptives.** Answers such as "N/A", "-" or "None" — the list under *What counts
  as no response* in Text Coding's column picker — were already left out of the coded
  texts a code's percentage is divided by, and out of its Records count, but a code
  applied to one still counted it under *Count* and *Texts*. So a code could read more
  than 100% of the coded texts, and *Texts* could exceed *Records* on a question
  everyone answered once. Such answers now count nowhere in the Descriptives — the
  summary table, the heatmap, the bar and stacked-bar charts, their Canvas embeds, and
  the Frequencies and Source Data CSVs — as that list has always said. If one of those
  answers is a real answer in your study, take it out of the list and it counts
  everywhere, coding progress included. **A code's Count, Texts, percentages and word
  share fall where you coded such answers;** a Canvas embed of an affected chart says
  its figures have changed. (#1526)
- **"Unclear" and "Unsubstantive/Artifact" no longer show a share of the coded total.**
  A passage or answer marked only with them has never counted as coded, so their *% of
  Coded* and *% Texts* divided their count by a total that left those very passages out,
  and could read 150% or 200%. Those two cells now read "—", and a note under the table
  says why — under *Per Code* and *Per Category* alike. Their other columns (*% Docs*,
  *% Rec.*, and the rest) keep their numbers, and their counts change only where the entry
  above applies. The Frequencies CSV leaves the same columns blank for them and says why
  above the table. (#1526, #1529)
- **The Descriptives charts no longer draw "Unclear" and "Unsubstantive/Artifact" as a
  share of the coded total.** Under *Proportion* with *Coded only*, the heatmap, the bar
  chart and the stacked bar divided their counts by the coded passages — a document's
  "Unclear" cell could read 400%. They are left off those charts now, and a note under the
  chart names them and says why; *All segments* and *Count* draw them as before. The *Coded
  only* option now says what it divides by. (#1529)
- **If a universal code was ever filed in a category** (possible only through an imported
  project file, or a project changed outside the app), that category no longer counts it
  under *Per Category*: it has its own row, as the codebook already showed it, and the app
  now refuses such a filing. (#1529)
- **A Canvas figure whose coded shares changed says so.** An embedded summary table, or a
  *Coded only* chart, placed before this update with "Unclear" or "Unsubstantive/Artifact"
  on it shows "The figures have changed" once, with *Mark as reviewed* — its shares changed
  even where no count did. When a figure's numbers change but its headline does not, the
  notice no longer reads "5 coded is now 5 coded". (#1529)
- **The co-occurrence matrix counts what you selected.** A kind of source you selected
  nothing from used to count in full, so selecting one interview still counted every
  document and observation clip; and at the passage level, selecting one survey question
  still counted every question. The matrix now counts exactly your selection, at both
  levels — on screen, in its CSV, and in Canvas embeds and exports of it. With nothing
  selected it counts every source the sidebar shows, as before. An answer your project
  treats as no response ("N/A", "-" and the rest of that list) no longer counts in it
  either, as it no longer counts in the frequency table. **Co-occurrence counts fall
  wherever a selection was made or such answers were coded;** recheck any you have reported. A Canvas embed of a
  co-occurrence matrix placed before this update says its figures have changed. (#1527)
- **The co-occurrence figure's N counts every unit the matrix counted.** It left out
  document passages and observation clips, so on a project with documents the N could
  be smaller than a count inside the matrix, and a documents-only project showed N = 0.
  (#1527)
- **The Frequencies CSV is the Descriptives summary table.** It now holds the table's own
  columns and numbers — *Count*, *% of Coded*, *% Words* and *Sources*, then the count and
  share for each kind of source the selection holds (conversations and their participants,
  documents, observation clips, survey answers and their records) — for the codes and
  sources you selected, per code or per category as the table shows them, with the table's
  notes above it and a totals row. It used to be counted another way: from the Text source
  it wrote 0 for every code, under All it had no column for survey answers, it listed
  every code whatever you had selected, with a selection it counted every source of a kind
  you had selected nothing from, and its share of conversations divided by the
  conversations holding any coding. With nothing selected it holds every code and every
  source the sidebar lists (with *Text*, every survey question); from the Export dialog,
  the whole project. **Its columns are renamed and depend on what you selected, notes can
  come before its header, and its rows run from the largest count down — a script that
  read the old file needs updating. Frequencies exported before this update can differ
  from the table; recheck any you have reported.** (#1528)
- **The Excel workbook's Audit Trail says who did each act.** A new *Coder* column, added
  at the end so no other column moves, names the coder behind each entry. The sheet still
  lists the newest 1,000 entries, and now also every time someone revealed colleagues'
  work in blind mode in this copy of the project, however long ago; its last row says how
  many older entries it left out, which it used to do without a word. A reveal made in a
  colleague's copy is not carried over when you merge it. (#1532)
- **Blind coding now reaches the files.** While your colleagues' coding is hidden, the
  Export dialog's coding files hold your own coding: the Excel workbook (its coding sheets
  and Audit Trail, and a new *Scope* sheet at the end saying whose work each sheet holds),
  the Study, Frequencies, Coded Segments and Co-occurrence CSVs, and the R export, which
  leaves out intercoder agreement while the Reliability tab is hidden from you. The
  workbook, the Study and Coded Segments CSVs and the R export end their file name with
  your name; the Frequencies and Co-occurrence CSVs say it on their first line. The dialog
  says blind mode is on and has the same *Colleagues hidden* button as the coding screens;
  revealing is logged. The codebook's usage counts still include every coder, as the
  Codebook page does, and a project file (.mmproject) still holds everyone's coding: it is
  what a colleague's merge reads. Before this, a file exported while blind held every
  coder's work — by name, passage and rating. The analysis page's own Segments CSV now
  matches the page beside it too. (#1530)
- **The Text Coding page's Export, its Cross-analysis panel, the Quote Board and the
  analysis page's passage lists follow blind mode.** While you are blind, Cross-analysis
  no longer lists colleagues by name in its coder filter and counts only your coding (its
  CSV says whose coding it holds); the Quote Board shows only your codes on each quote, so
  a quote only a colleague coded sits under *Uncoded*; the passages under a code, and
  the *By Source* view, show only your codes; and the Codebook's *Sample Segments* come
  from your own coding (its usage counts still include every coder). Revealing colleagues'
  work on one screen now reveals it on all of them and in the Export dialog. (#1531)
- **Text Coding › Cross-analysis: with questions from two or more datasets and a filter
  on only some of them, the comparison leaves out the datasets no filter applies to, and
  says which.** Before, every record of those datasets was counted as matching, so
  *"N records, M texts match"* and the filtered percentages included them (with a Wave 1
  filter, every Wave 2 answer counted as Wave 1's subgroup). The overall side is now the same
  datasets, so the comparison sets a subgroup beside the population it was drawn from. A
  filter now names what it selects (*"region is one of North"*, *"age above its mean
  (41.83)"*), and a line under the filters says they apply to the code frequency
  comparison only — the cross-tabulation, code density and response length never took
  them. **Recheck any filtered comparison across several datasets you have reported.**
  (#1534)
- **Export dialog: the *Summaries* option is now *Sources*, and unticking it leaves the
  sheet out.** From 1.5.2 to 1.5.8 the workbook's *Sources* sheet was included either
  way. (#1534)
- **Qualitative analysis › Exports › Segments CSV: the file's name ends `_selection`
  whenever the page's selection, its codes, a participant filter or leaving interviewer
  turns out (the page's default) can make it less than every coded passage, and under the
  *Text* source the export is unavailable and says why.** The file lists coded passages
  (interviews, documents and clips) and never survey answers: it is the file the coding
  import reads back, by its *Unit ID* column. So with only questions selected there is
  nothing to export, and with questions selected beside passages a line under the export
  says the answers are not in the file. The Export dialog's
  Segments CSV is unchanged. (#1535)
- **Qualitative analysis: a participant filter counts what is linked to the selected
  participants, on every screen.** A filter built from demographic values (*Filters* in the
  sidebar) narrowed interview turns and survey answers but counted every document and every
  observation clip, so under one group's filter a document linked to someone in another
  group, or to no one, still counted; the Quote Board did the opposite and left out every
  document quote and clip, the selected people's own documents included. Every screen now
  reads the filter as the code-by-group comparison now does (above): interview turns by
  speaker, documents by the person each is linked to, survey answers by record.
  Observations have no participant link, so their clips are left out while a filter is
  on, and a line under the filters says so. The saturation curve and the Timeline do not take the filter, and each
  says so while one is on. **Recheck any figure you reported with a participant filter on a
  project that has documents or observations.** (#1536)

### Fixed

- **Three tables can now be sorted from the keyboard.** The qualitative comparison table,
  Data Quality's missing-values table and the post-hoc comparisons table could be re-sorted
  only with a mouse: their column headers were not buttons, so there was nothing to Tab to.
  They are buttons now, as in the code summary table. In all four tables a screen reader
  hears a column's name without the arrow drawn beside it, and its order from the column
  that is sorted. The comparison table's group headers read with a space before the group
  size — *"Clinical Services (n=2 participants)"* — and a group's hover text says
  *"1 passage"*, not *"1 segments"*. (#1465)
- **A grouped frequency table is named for its group.** When a frequency table is split by
  a group, a screen reader heard each group's table by the variable's name alone, so group
  A's and group B's tables sounded the same. Each table's name now carries its group —
  *"q1 (A)"* — as the Canvas export already labels it. Nothing on screen changes. (#1466)
- **Ratings page: choosing a code puts keyboard focus on the rating scale.** Choosing a code
  whose passages had not loaded yet removed that code's button while they loaded, and the row
  read *"All codes 0"*, so keyboard focus fell to the top of the page; and choosing a code
  whose passages were already loaded, when its first passage was the one on screen, left focus
  on the button, where the number keys and Escape did nothing. The row now keeps its codes and
  counts while the queue loads, and once the passages are there focus moves to the rating
  scale, every time. (#1467)
- **Qualitative analysis: a participant filter stays on until you change it.** Collapsing
  and reopening *Filters* cleared the filter you had chosen; a filter that came with a link
  or a saved analysis was cleared the moment *Filters* was opened; and a saved analysis, or
  a link to the page such as *Analysis › Qualitative* or a search result, opened while
  *Filters* was open kept the panel's filter instead of its own. The filter now changes only
  when you choose or clear a value, or when a saved analysis or a link brings its own (or
  none). A filter that came with a link or a saved analysis — which records the
  participants, not the values that chose them — is described under *Filters*, with a
  *Clear filter* button. (#1537, #1542)
- **Qualitative analysis: filter values that no participant holds together no longer show
  the whole project.** Choosing, for example, a group and a site that no one shares applied
  no filter at all, so every figure counted the whole project beside the values you had
  chosen, and a saved analysis made then was unfiltered. The page now says that no
  participant matches, shows no figures, and holds its exports and *Add to Materials* until
  a filter is changed. (#1538)
- **The Cross-analysis CSV holds the comparison on screen.** In every version before this
  one it never applied the panel's subgroup filters: its *Filters* row read *None* and it
  gave every code's overall count, whatever was filtered on screen. It now holds the filtered
  and overall counts the panel shows, names the filters and their values, states how many
  texts and records each side counts, names any dataset left out of the comparison, and
  says its Response Length section is not filtered. While a filter is unfinished the
  export waits and says so. **Export again any Cross-analysis CSV you meant to be
  filtered.** (#1534)
- **Qualitative analysis › Exports › Segments CSV holds the passages you selected.** Before
  this version, one selected document or clip exported every coded passage in the project,
  an interview selected beside a document left the document out, the code selection was
  ignored, the *Text* source exported every passage, and a participant filter left out every
  document passage, the selected people's own documents included. The file now holds
  exactly the interviews, documents, clips and codes you selected (every coded passage when
  nothing is selected, interviewer turns as the page has them), a participant filter
  narrows it as the screens do (#1536), and a coder filter keeps only those coders' rows.
  **Export again any Segments CSV you made from a selection or under a filter.** (#1535)
- **A project with several million codings opens.** On our largest test project (3.6
  million codings), the project list said the projects could not be loaded and a project's
  Overview failed, because finding out who had coded the project counted every coding —
  about 30 seconds, longer than the app waits; on a project of 1.4 million it cost every
  page about 3 seconds. The project list, every project page and the analysis page now ask
  each coder whether they have a coding there, which takes a few milliseconds whatever the
  project holds, and the project summary no longer holds up the rest of the app while it
  counts. At 3.6 million codings the code list and the categories still take over a minute,
  longer than the app waits, so that project's coding, Codebook and analysis pages still do
  not load. **No reported number changes.** The first launch after updating builds one
  index on your codings; see *Upgrade notes*. (#1463)
- **The Qualitative analysis page loads on a large survey project.** On a project with
  about 1.4 million codings on open-text answers, the page said the coding counts could not
  be loaded: its requests ran one after another, and counting the coded answers alone took
  about half of the 30 seconds the app waits. That count now reads the codings once instead
  of three times (about 7 seconds instead of 14 there), and the page's slow requests — the
  code list, the categories, the conversation list, the frequency count and the list of
  open-text questions — run side by side without holding up the rest of the app, so the
  coding counts arrive in about 11 seconds. **No reported number changes.** (#1463)
- **Withdrawing a participant now also removes their words from turns that were
  combined and later separated again.** If one of their turns was merged with someone
  else's, the merged turn edited, and the merge then undone, the edit's entry in the
  project's history kept the merged words, and the Excel export's Audit Trail sheet
  listed them after the withdrawal. The same was true of an edit made to a piece of a
  split turn before the split was undone. And once such a merge was undone, a Canvas
  quote taken from the merged turn across the point where the two turns joined stayed on
  the Canvas, in its snapshots and in its exports, because those words sat inside neither
  original turn. A withdrawal now finds these through the project's history and removes
  them, as it already did for turns still merged; for these, a quote of only the other
  speaker's words is kept. History from before a project was imported from a file is not
  searched. Still open: words in a conversation or dataset deleted before the withdrawal
  (#1546); a turn stored under the same internal number as an earlier, removed one, where
  the withdrawal can remove that earlier turn's history and another participant's quote
  (#1547); and a joined quote is missed if one of the original turns was edited after the
  merge was undone (#1552). (#1473)
- **A withdrawal made in a colleague's copy no longer disappears when the copy is
  merged in.** If a colleague withdrew a participant in their copy, merging that copy
  kept the participant and all of their data in your project, said nothing, and from
  then on the project could not be duplicated or copied — and the message said to
  import a copy made after the withdrawal, which could not help. The merge now stops
  before changing anything and names the participants your project still holds, so you
  can withdraw them here first and then merge the copy again; the Merge page says so as
  soon as the file is chosen. A project already in that state now says what fixes it
  when you duplicate, copy or merge into it: withdraw the participant in the project
  itself. Until you do, every merge into it is refused, and that message says the copy
  records the withdrawal even when the record is the project's own (#1552). (#1470)
- **Importing a transcript no longer brings a withdrawn participant back under their
  name.** A withdrawal remembered only the participant's ID, so a transcript that named
  them the way the project already knew them — say "Maria", where their ID was M01 —
  made them a participant again. A withdrawal now also remembers the names the project
  knew them by (their display name, their speaker names and the labels their turns
  arrived with), kept as one-way codes like the ID, and a transcript import never makes a
  speaker with one of those names, or the ID, into a participant. A withdrawal made in an
  earlier version remembers the ID only. Someone else who shares one of those names — or
  a generic label such as "Speaker 2" that the withdrawn participant had — is left
  unlinked too; give them a different name under Map Speakers. Linking records and
  merging a copy still recognise the ID only, so a colleague's copy that knew them by
  another name can bring their words in without a word said (#1552). (#1472)
- **The import now says when it left a speaker unlinked because of a withdrawal.**
  Before, a speaker named with a withdrawn participant's ID was left unlinked with no
  word, and the transcript's turns were imported. The import's warnings now count those
  speakers (never naming them), say how to link someone else, and say that if the
  transcript holds the withdrawn participant's words, importing it brought them back and
  deleting the conversation removes them. (#1391)
- **The Qualitative analysis page says nothing has been coded yet when the only coding on
  survey answers is "Unclear" or "Unsubstantive/Artifact"**, as it already did for
  transcripts and documents; before, it opened the analysis tabs as though something had
  been coded. The Descriptives also stop holding up the rest of the app while they count
  on a large project (about 11 seconds on a survey with about 1.4 million codings). **No
  reported number changes.** (#1526)
- **The co-occurrence CSV is the matrix on screen.** It was always the passage-level
  matrix over every survey question, whatever the screen showed, and from the Export
  dialog it left every survey answer out. It now follows the level and the selection,
  opens with a line stating how its pairs are counted (and, at the source level, that it
  counts sources), with the header on the line below, and a project-wide export includes
  survey answers. The matrix and its CSV also stop holding up the rest
  of the app while they count on a large project (about 10 seconds on a project with
  millions of codings). (#1527)
- **The Source Data CSV holds what the screen holds.** With some sources selected it
  also listed every document, observation and survey question of the kinds you had
  selected nothing from, and it left interviewer turns out even when you had included
  them. It now lists only what you selected and follows *include interviewer turns*. It
  also stops holding up the rest of the app while it counts on a large project. (#1528)
- **The Quote Board opens with a thousand quotes or more.** From about 1,000 quotes it
  answered with an error, because of a limit in how it looked up the turn before each
  quote. It is also much faster on a large project, and no longer holds up the rest of the
  app while it loads. (#1539)
- **The Text Coding export keeps its `.csv` ending with a long project name.** The file's
  name was cut at 80 characters, ending included, so a project name longer than about 55
  characters downloaded without `.csv`. (#1530)
- **The exported R script no longer stops at a saved Cronbach's alpha whose records
  have gone.** A saved alpha whose data had since lost all but one complete record
  stopped the script there, and nothing after it ran; with two it printed an alpha the
  app refuses. Below three complete records it now prints the app's own reason —
  *"Not computed: Cronbach's alpha requires at least 3 complete records, got 1 as in
  Mixed Measures."* — and the script carries on. Alpha's output also prints now when
  the script is sourced; before, it printed nothing. (#1540)
- **The group-comparison CSV says what its tests covered.** It gave no degrees of
  freedom, left a row whose test did not run blank with no reason, never said which
  groups you had excluded, and printed an ANOVA's F beside a one-value group the F had
  left out, with nothing to say so. A last *Note* column now gives the screen's
  sentence for a left-out group or a test that did not run, degrees-of-freedom columns
  stand beside the statistic, and a first line names any groups you excluded. **The
  *p* column moves one or two columns to the right (for Mann–Whitney it stays, and a
  *p method* column follows it), and a file with excluded groups has one more line
  above its header; a script that reads this file by position needs updating.** (#1543)
- **A file exported under a participant filter says so on its first line** — the values
  chosen (a filter from a link or a saved analysis gives the count alone), how many
  participants, and which passages a filter keeps — in the Co-occurrence, Source Data,
  code-by-group Comparison, Frequencies and Quote Board CSVs. The Source Data and
  Comparison CSVs also now say a coder scope (blind mode or a coder filter) or the
  consensus layer, which they never did; the machine layer is not yet named there
  (#1558). So a Source Data or Comparison file exported under any of these, and a Quote
  Board file exported under a filter or while blind, starts with one line above its
  header (in R, `skip = 1`). (#1545)
- **The Value display and Denominator boxes in the qualitative chart options show only the
  option's name.** A closed box also showed the option's explanation, which did not fit the
  one-line box and ran out of it; the explanation now stays in the open list. (#1561)
- **Numbers in the Quantitative cross-tab, the qualitative heatmap and co-occurrence matrix,
  and Text Coding's cross-tabulation are readable on every cell colour,** in both themes and
  in exported images — the text colour now follows the cell's colour. (#1560)
- **The Data Quality link after a dataset import goes to the Data Quality tab.** When an
  import recognized values as missing (such as "N/A"), its **Review them on the Data Quality
  tab** link opened the Analysis page's overview instead. (#1567)

## [1.5.8] - 2026-10-30

### Security

- **Moved the desktop app to Electron 44.9.3** (from 44.5.1). It blocks compromised
  eMudhra intermediate certificates that someone intercepting your network could
  have used to impersonate GitHub to the update check (GHSA-jr5w-w6x2-84p9), and
  carries the 44 line's fixes since 44.5.1. (#1366)
- **An exported R script no longer runs R code that arrived in someone else's project
  file or codebook.** The R export wrote dataset, code and category names into comments,
  and a saved chart's settings into the script itself, without checking them. A name
  holding a line break, or a chart setting holding text where a number belongs — both of
  which a project file or codebook from someone else can carry — could run commands on
  your computer when you ran the script. Every name is now escaped, and a chart setting
  reaches the script only as a real number or one of the app's own choices: a bad
  formatting value falls back to its default or is left out, and a proportion the app
  could not compute is skipped with a note saying why. (#1468)
- **A grouped answer that starts with "=" is written to Excel as text, never as a
  formula.** The dataset workbook wrote the group a recoded answer falls into without the
  check every other cell gets, so a group label beginning with "=" — which a project file
  from someone else can carry — became a live formula when you opened the export. (#1485)

### Fixed

- **A database update that fails partway is now undone completely, and the app
  says so.** When a new version first opens your project it may update the
  database. If that update fails — a full disk, say — everything it had changed is
  rolled back, so the database is exactly as your previous version left it, and that
  version can still open it. Before, part of the update stayed in place and every
  later launch failed. Each of those failed launches also replaced one of the
  copies taken before the update, until none was left from before it. An update
  that would leave broken links between records is now undone the same way, rather
  than kept and then refused. The message now says that nothing was changed, where
  the copy taken before the update is, and, when the disk is full, to free up space.
  (#1312)
- **A large project from an early version finishes updating instead of timing
  out.** The startup screen now says the data is being updated and waits up to 30
  minutes for it; quitting during the update stops and undoes it on every platform,
  and it runs again next time. (#1362)
- **Importing a document no longer deletes text that sits between `<` and `>`.**
  Text, Word and PDF imports removed everything from a `<` to the next `>` (in Word
  and PDF files, within one paragraph or line) and turned HTML codes such as `&amp;`
  into the characters they stand for, without saying so. "I scored <5 on one and >9
  on the other" arrived as "I scored 9 on the other", and transcription marks such as
  `<laughs>` vanished. Such text is now kept as written. **A document imported before
  this change may be missing such text;** the original file is kept, so importing it
  again brings the text back. (#1317)
- **A canvas with a quote waiting in its Unsorted section opens again.** Sending a
  quote to a canvas from the Quote Board made that canvas fail to open, save,
  duplicate or restore a snapshot, and nothing in the app could take the quote back
  out. Quotes in Unsorted are now listed by the words they quote. (#1316)
- **Bar charts label every bar with its own value.** In the frequency bar chart,
  the horizontal bar chart and the stacked bar charts, every label after an
  empty category showed the value of an earlier bar — "20%" printed where the bar
  was 30% long — on screen and in the saved PNG and SVG images, while the bar
  lengths and the frequency table were right. Grouped stacked charts, diverging or
  not, were affected even with no empty category. Clicking a bar in the
  qualitative comparison and stacked charts could open the wrong code. An empty
  category now shows no label, and an empty row in the horizontal bar chart no
  longer shows its "(n=…)"; the tooltip still gives both. **A chart image saved, or
  a Canvas exported, before this change may carry wrong labels** — redraw it to
  check. (#1314)
- **Descriptives charts can be placed on the Canvas and exported again.** Saving
  any Analysis chart to Materials also stored settings from the Relationships &
  Comparisons tab. So a Descriptives chart on the Canvas said "Correlation
  matrices can't be drawn on the canvas yet", was left out of the Markdown, HTML
  and PDF exports, and reached Word only as a table. After a visit to Comparisons,
  it was drawn as a group comparison under the frequency chart's title. A chart now
  saves only its own tab's settings. Charts saved before this are repaired when the
  app starts or a project file is imported — in Materials, on every canvas that
  embeds them, and in canvas snapshots. A canvas that showed the wrong comparison
  will say "The figures have changed…" until you mark it as reviewed, because its
  numbers really did. (#1315)
- **A scale measured in several datasets scores its respondents again.** A record's
  score over a variable group was judged against every item of the group in every
  dataset, so a record needed answers to at least half of all the group's items: in a
  group spanning two datasets one skipped item could cost a record its score, and in
  three complete datasets no record was scored at all. A saved t-test or ANOVA on such a
  score failed or used too few people. A record is now scored when it answered at least
  half of the items its own dataset asked. A saved test on a group now scores records
  by the same rule as the stored scores, uses only the items a metric is narrowed to,
  and tests a proportion metric on each record's proportion. An item nobody answered
  still counts toward its dataset's items. Scores and saved tests the new rule changes
  are marked out of date when the app starts or a backup is restored. (#1313)
- **Word documents import the text Word keeps inside other elements, and say
  what they leave out.** A Word import read only plain paragraphs, so it silently
  dropped text in tracked insertions, content controls (form fields), simple fields
  such as a date, smart tags and text boxes. A form made only of content controls
  was refused as empty, and a sentence edited with Track Changes arrived as neither
  version. Tracked changes are now imported as if all of them were accepted, and
  the import says so. Tables, comments, footnotes, endnotes, equations and the text
  in headers and footers are still not imported, and the import now counts each
  kind it left out, including tables inside content controls and text boxes. A
  picture in a text box is stored once instead of three times, and a 20,000-paragraph
  document reads in under a second instead of over 20. **A Word document imported
  before this change may be missing text;** the original file is kept, so importing
  it again brings the text back as a new document. When several files are imported at
  once, the preview names the file it shows and says the others are checked when they
  are imported. (#1318, #1494)
- **Editing a turn's or paragraph's text no longer moves its quotes onto other
  words.** A quote's position was not adjusted when the text around it changed, so
  fixing a typo earlier in a turn shifted every later quote on it onto different
  words — in the Quote Board, the exports and new Canvas placements — and
  shortening a turn could leave a quote empty. A quote now follows its words through
  an edit. When an edit changes words at a quote's edge — lengthening the word there
  included, such as "said no" to "said nothing" or "able" to "unable" — runs across it,
  or removes it, the workbench shows the quote before and after and asks whether to
  keep it as shown (over the whole new word, for a lengthened one) or remove it; a
  quote with no words left can only be removed. Cancel keeps the editor open with your
  text, and punctuation typed next to a quote changes nothing. The editor stays open
  until the save has gone through, "Saved" appears only then, and a failed save keeps
  what you typed. Undo puts every quote back where it was; an undo that would lengthen
  a word at the edge of a quote made after the edit is refused, and says so. Edits to a
  document paragraph are now recorded in the Audit Trail, without the text. (#1319,
  #1477)
- **Withdrawing a participant removes their words where the app had copied them, and
  says what it cannot remove.** A turn merged with someone else's kept their words, under
  a combined speaker name or under no speaker at all, and so did each part of a split of
  such a turn; the withdrawal report did not count them. The Canvas kept their quotes in
  its sections and snapshots; the Audit Trail kept their earlier wording, edited answers
  and name; and a saved frequency could still list a unique answer. Now a merged or split
  turn holding their words is blanked whole — the other speaker's own turn from before the
  merge is kept, and Unmerge brings it back — and combined speaker names are renamed.
  Canvas quotes of their words, including one whose quote had already been deleted, read
  "[Removed at the participant's request]", audit entries keep what happened but not the
  words, and saved results are computed again. The confirmation now says that the backup
  it takes, earlier backups, safety copies and files already exported still hold
  everything removed, and that recordings are not edited. If any part cannot be completed,
  nothing is changed. Not yet reached: a turn merged with theirs and later unmerged keeps
  their words in a Canvas quote of it, and in the Audit Trail if it was edited. (#1320,
  #1473)
- **A colleague's copy of a project can now be merged back.** Every import of a
  project file gave it a new identity, so a copy a colleague imported could never be
  merged with the project it came from — only a call the app never made could do it.
  When no project here shares the file's identity, *Import* now keeps it, and
  *Import as an independent project* gives the copy a new one, as every import did
  before. The import first asks which of the file's people is you, so your earlier
  coding stays yours and a colleague's stays theirs, and it says what a later merge
  refuses (splitting or joining a turn or paragraph, editing its words, or freezing or
  unfreezing an observation's clips) and that undoing the change clears the refusal.
  A file exported by a version before 1.5.8 does not record who its coders are, so
  *Import* takes it only when nobody but you coded in it; otherwise it asks for a new
  export from an updated copy, or an import as an independent project. **Copies
  imported before this version were given a new identity and cannot be merged back**;
  export the project again from this version and import that file. When a project here
  does share the file's identity, the choice that used to read *Import as new copy* now
  has the same name, *Import as an independent project*. (#1321, #1508, #1469)
- **A coding copy or a merge no longer makes two people one coder.** Every install's first
  coder is called "Researcher", and coders were matched between copies by name alone, so a
  colleague who imported the lead's project found the lead's coding under their own coder.
  Each coder now carries an identity in the project file, and imports and merges recognise
  who a coder is before what they are called. A coding copy never matches a coder by name,
  and Merge's confirm step pre-selects only a coder it recognises as the same person; one who
  only shares a name waits for your answer. *Import as an independent project* and *Overwrite
  my copy* still match a coder they do not recognise by name, as before. Merging the same file
  again proposes a coder the first merge added, and the confirm step names the numbered name
  a new coder will get. The agreement note counts the people already coding the project. The
  update gives every existing coder an identity, separately on each computer, so a colleague
  from before this version is known here only by name: each merge asks about them, and a
  *Map to* answer is not yet remembered. (#1352, #1246, #1273)
- **A participant who withdrew does not come back.** Merging a copy made before a
  withdrawal brought the person back — their record, answers and quotes — and after
  their turns were blanked every older copy was refused for good. What a withdrawal
  removes is now remembered in the project (by identity, and their ID as a one-way
  code, which is not anonymisation), so a merge leaves it out and says how much, an
  import of a copy that still holds them is refused, linking records never recreates
  them, and adding or renaming a participant to their ID asks first — someone added
  that way stays added, in copies of the project too. A transcript speaker labelled
  with their ID is left unlinked, but one labelled with their name can still recreate
  them. Project files exported afterwards carry the record; a copy made before the
  withdrawal does not, so another computer that never had the record imports it as it
  is, and versions before 1.5.8 ignore the record. A withdrawal made in a colleague's
  copy does not reach your project through a merge: withdraw the person in your own
  project as well. The withdrawal confirmation counts unlinked records that carry their
  ID. Merging after deleting and re-creating a participant or a quote no longer fails,
  and a deleted record whose person now has another record is added back unlinked, and
  said. (#1190, #1471)
- **Merge lists what else the file holds that this project does not, before it runs**
  — sources, participants, datasets and records by name, and how many quotes, notes and
  memos — so something deleted here since the copy was made can be recognised before it
  comes back. A plain delete is not yet remembered the way a withdrawal is. (#1190)
- **Failure messages no longer send you to a server log.** A desktop install has no
  log you can open. A failed import, merge, duplicate or codebook import now says
  that nothing was changed and that it is safe to try again; a duplicate that runs
  out of disk space says so; and a failed missing-data summary shows the server's
  reason, or says to change the variable selection. (#1268)
- **A formula that compares a variable with an answer in quotes now matches the
  rows that gave that answer.** On a variable with value labels, `[Q1] == "Agree"`
  compared the quoted word with the answer's stored number, so it was false on every
  row (and `!=` true on every row), with no warning. It now compares the answer,
  ignoring case; a quoted number, such as `[Q1] == "4"`, still matches the code. The
  formula dialog now shows each warning in full instead of a count, warns when a
  quoted answer is not one of a labelled variable's answers or is a missing-data code,
  and its preview treats declared missing values as missing, as saving does. **Computed
  variables written this way are marked out of date** when you update, and when you
  import a project file from an earlier version: the Data and Variables views and the R
  script say so, and *Recompute* brings them up to date. (#1368)
- **A damaged Word file is refused with an explanation instead of an internal
  error.** Eleven kinds of damage, from a broken part inside the file to an
  unreadable compression method, answered with an error; the import now says the file
  could not be read as a Word document. A damaged header, comment or style part still
  refuses the whole file, even when its text is intact. (#1372)
- **The Kruskal–Wallis effect size is now the ε² it is labelled as.** It was computed
  as (H − k + 1)/(n − 1), which is neither of the two formulas Tomczak & Tomczak
  (2014) give. It is now their H/(n − 1), which always lies between 0 and 1. Every value
  moves up by (k − 1)/(n − 1) — most on small samples, where an effect-size label can
  move up a category. Files exported before this version keep the old value. (#1327)
- **Canvas HTML and PDF exports are safe to open and share.** A quotation mark in a
  chart title or a link could add markup to the exported file, and a link of any kind
  kept its address. Every value is now escaped, a link keeps its address only for web
  (`http`, `https`) and email (`mailto`) addresses (other links keep their words), and
  the file carries its own content-security policy, so no script can run in it.
  (#1339)
- **A statistic that could not be computed is no longer drawn as zero.** A mean,
  proportion or variable-group score with no values left after missing data was
  excluded showed as a zero bar, a dot at 0, or a 0 in the Canvas export tables. The
  bar and dumbbell charts now mark it "—", with "Not computable for this data" when
  you point at the mark; the line chart leaves a gap, and its screen-reader table
  says why; the Canvas export tables print "— Not computable for this data." The
  Canvas dumbbell table no longer shifts later values one column to the left when a
  variable has no result for a group. (#1363)
- **Coding refreshes the analysis pages straight away.** Qualitative Analysis, the
  content and quote lists, the Canvas's qualitative charts, the Ratings queue and Text
  Coding's Analysis tab could show counts from before your last coding for up to a
  minute (the Canvas's for five). Editing your own cell in Reconciliation, or
  recomputing consensus, now refreshes them too. (#1337)
- **Adding or unarchiving a coder turns blind mode on at once.** Archived coders stay listed in
  Settings, and can be unarchived, after you archive your last colleague. *Archive* and
  *Unarchive* keep keyboard focus while they work. (#1387)
- **The Data view tells assistive technology where a record sits in the whole
  dataset.** It shows 200 records a page, and the table's rows were counted within
  the page alone; on a dataset with more than one page, the table now gives the
  whole dataset's row count and each row its place in it.
- **A grouped bar chart or table shows each group's own numbers — on the Canvas, in
  the Analysis view and in every export.** A Canvas bar chart, table or histogram of
  a grouped variable (a mean score by site, say) showed one number under the variable's
  name, and that number belonged to the records with no value for the grouping variable
  (or, when every record had one, to the first group by name). The Analysis view's
  Summary Table and Histogram did the same under *Group by*, and the Word export's table
  was wrong for every grouped chart. Each group now shows its own value and n: the
  Summary Table has a row per variable and group, a grouped histogram shows the
  variable's whole distribution and says so, groups you hid stay hidden on the Canvas
  and in its exports, and the exported table of a grouped bar chart or table has a row
  per group. A Word export made without chart images (from the Spatial view) now carries
  the same tables as the Markdown and HTML exports, and a table too large for Word says
  so. (#1406)
- **The Data view's page buttons keep keyboard focus.** On a dataset with more than
  one page, pressing *Previous*, *Next* or *Go* from the keyboard could leave focus
  nowhere — on reaching the first or last page, while a page loaded, and after every
  *Go*. The buttons now
  keep focus while a page loads (a second press does nothing until it arrives);
  reaching the first or last page moves focus to the other page button, and *Go*
  returns it to the record-number box. (#1407)
- **A histogram's screen-reader caption says it is a histogram.** On the Canvas and
  in the Analysis view it said "Vertical bar chart"; it now says "Histogram" and the
  number of bins. (#1408)
- **A grouped vertical bar chart of answers shows every answer the groups gave.** In
  the Analysis view, a vertical bar chart of one variable's answers by group took its
  answers from the first group alone, so for a variable without declared answer labels
  (a number, or text from a CSV) an answer only other groups gave was not drawn and
  their bars added up to less than 100%. Every answer a shown group gave now has its
  place, in the variable's own order, on the Canvas too, and a group that answered but
  never gave it shows 0. In the horizontal version, the tooltip for an answer a group
  never gave now states that group's n instead of n=0. (#1455)
- **A group with no usable answers no longer shows as 0% in frequency charts and
  tables.** In the horizontal, vertical and stacked bar charts, the heatmap and the
  frequency table — in the Analysis view, on the Canvas and in the Canvas exports — a
  group whose answers to a question were all missing data was drawn as 0% for every
  answer, and its frequency table read 100.0% of nothing. The figure now names the
  group with "Not computable for this data", its cells read "—", and its counts stay
  0; a group that answered but never chose an option still shows a real 0%. A group
  whose members all left the question blank is still left out of the chart. A
  question nobody answered at all no longer disappears from a horizontal bar chart.
  (#1412)
- **The qualitative group comparison no longer reports 0% for a group with no conversation
  turns.** When a demographic group had no participant turns in the conversations compared
  (its members were surveyed but never spoke, spoke only in other conversations, spoke only as
  facilitators, or are linked only through a document), the comparison showed 0.0% for every
  code and, beside one other group, a difference as large as that group's whole share,
  ranking the codes by it. Those cells now read "—" and the comparison says why, no
  difference is reported for them, the CSV leaves them blank, and the Canvas chart and its
  exports say the same. The comparison also now says what it counts: codings in
  conversations only, through each speaker's participant link — documents, open-text
  answers and observations are not included. (#1421)
- **Ratings and rating scales refresh the figures they feed.** After a rating on a coding
  page or the Ratings page, or a change to a code's rating scale, Reliability's rating
  agreement could keep its old numbers for up to five minutes, and the reconciliation grid,
  the consensus count and the participant table's "out of date" marker for up to a minute; a
  rating on a coding page also left the passage in the Ratings queue for up to a minute. They
  now update when you next open them. (#1425)
- **The Ratings page keeps your place.** Coming back to the window after a minute, changing the
  code filter or loading the next batch could skip unrated passages, send *Previous* to a
  different passage, and count your ratings twice ("Nothing waiting to be rated." with a
  passage still on screen). Returning to a filter, or choosing the code you were already on,
  started again at its first passage even when you had just rated it. The passage you are on
  now stays put, a re-read no longer counts a rating twice, a filter you return to starts
  afresh — with a brief "Loading the queue…" when its list may be out of date — and choosing
  the code you are on does nothing. (#1456, #1480)
- **From this version on, opening data that a newer version has updated stops with a
  message that says so, and changes nothing.** Running an older version on such data —
  reinstalling it, or opening an old copy of the app still on disk — took a full copy
  of the data at every launch, replacing, one launch at a time, the older copies that
  are the only way back, and then stopped with an error that did not say why. The
  message names the version you are running and says to install the newest one.
  Versions before 1.5.8 do not have this check, and this version updates your data, so
  reinstalling one of them after updating still takes those copies. (#1476)
- **A Canvas chart hides the groups you hid, on every chart type that draws
  groups.** The horizontal frequency bar, heatmap, stacked bar and line charts drew
  groups you had hidden, and so did their picture in an HTML, PDF or Word export. A
  grouped line chart showing a single group also keeps that group's name on its
  exported table. (#1479)
- **Scatter plots show their points in dark mode.** In Relationships & Comparisons, the
  scatter matrix and the enlarged scatter plot drew their points in a colour the app never
  defined, so they fell back to black — invisible on the dark panel, with only the trend
  line showing. The points now use the text colour, readable in both themes. The same
  undefined colour left the selected *Correlation Type* and *Cell Format* options without
  their selected style, and drew a heavy outline around the *Compare By* boxes;
  the options now use the app's selected style and the boxes look like the other menus.
  (#1493)
- **The withdrawal confirmation now says that your notes and codes on the person's survey
  answers will be removed.** It listed those notes under what stays, for you to review,
  but they are removed with the answers they belong to, and so are the codes on those
  answers. The confirmation now lists both under what will be removed. The withdrawal's
  entry in the Audit Trail now counts them, and counts the quotes of their answers it
  removed as well as those of their turns. (#1473)
- **After a withdrawal, no other page shows the person's data from memory.** The Data
  grid, Text Coding, the Content tab, frequencies and other analysis pages could go on
  showing their answers and words, and results computed with them, until each page asked
  the server again — up to five minutes later. Every page now asks again when you next open
  it, and the pages on screen refresh at once. (#1474)
- **The R script no longer replaces your computed variables with different
  numbers.** The exported `.R` script re-ran each computed variable's formula in
  R and wrote the result over the values in the data file. R cannot run them the
  way Mixed Measures does, so the results often differed: arithmetic on ordinal
  items (a 1–5 agreement scale, say) came out empty, an average over a scale starting
  at 0 came out one point too high, a sum of all-missing answers became 0, dividing by
  zero gave infinity, and a second dataset's records got values the app never computed.
  Two kinds of formula stopped the whole script, and every later statistic used the
  replaced numbers — a saved mean of 1.0 printed as 2.0. The script now keeps the values
  Mixed Measures computed, lists each formula as a comment, and names any
  computed variable that is out of date. The formula editor's "R equivalent" line
  now gives NA, not 0, NaN or infinity, for an all-missing sum or average and for
  division by zero, and quotes a backslash so R can read it. (#1322)
- **The exported R script now runs to the end and reads the right columns.** A
  variable group with a long or non-Latin name, two groups whose names differ only in
  capitals or punctuation, a dataset column named like a group's score, or a group with
  no scale score could make the script stop partway or read the wrong column; and in a
  project with several datasets, a dataset whose name starts with a digit, such as
  `2023 survey`, stopped it from running at all. Column names in the exported CSV change
  in three cases: a group whose name has no letters a–z or digits is now `group_score`
  (was `_score`), and in a project with several datasets, a dataset whose name starts
  with a digit gets an `x_` prefix and one with no letters a–z or digits is called `ds`.
  (#1371)
- **A proportion saved with "=" now counts correctly in the exported R script.** The
  script wrote `sum(x = 4)`, which R reads as naming an argument rather than comparing,
  so it printed a different count from the one the app showed, with no warning. It now
  writes `==`, as the app computes. (#1468)
- **An exported R script no longer stops at a name that is a word R reserves.** A variable
  group named "Function" or a column named `next` made R refuse the whole script, so not
  one line ran. Such a name now takes a trailing underscore in the script (`function_`,
  `next_`), and a column's takes it in the data file too — in a project with several
  datasets as well, where `survey__next` becomes `survey__next_`. (#1482)
- **An answer spelled "NA" stays an answer in the exported R script, and text answers are
  read as text.** R read "NA" — North America, Namibia, an ID — as a missing value while
  the app counted it, and it read an answer such as `45,000`, `F`, `1.0` or `10:00` as a
  number, a TRUE/FALSE or a time, so it matched none of the variable's categories and
  every such answer became missing in R. Only a blank cell is missing now, and every
  answer of a categorical or demographic variable is read as text — so a demographic such
  as age now arrives in R as text, and needs `as.numeric()` before arithmetic. (#1483)
- **One control character no longer stops an Excel, Word or codebook export.** An answer,
  name or Canvas text holding a character such as the line break FileMaker uses inside a
  cell, or Word's manual line break pasted as text, made the whole Excel or Word export
  fail, and wrote a REFI-QDA codebook file that would not open — not even in Mixed
  Measures. That line break is now written as a line break (as a space in a sheet's name
  and in the codebook file's names) and other such characters are left out; the project
  itself, the CSV exports and the R export keep the text unchanged. (#1485)

## [1.5.7] - 2026-10-17

### Changed

- **A CSV file whose quotation marks don't pair up is now refused, with the line to
  fix, instead of being read wrongly.** A value that opens with a quotation mark and
  is never closed used to swallow the rows after it into one answer, without a word
  — a survey could import with fewer respondents than it has, and a transcript could
  run several turns together. Datasets, appended responses, transcripts and coding
  imports all now stop at the preview and say which line holds the problem. A file
  that imported before can now be refused: the same rule also refuses a quotation
  mark inside a quoted value that is not doubled (`""`), and text right after a
  closing quotation mark, both of which used to be read with the quotation marks
  silently moved or dropped. The rule changes nothing in a file whose quotation
  marks are correct. When a refused file seems to separate its values with
  semicolons or tabs, the message says that instead of pointing at its quotation
  marks. (#1127)
- **The document import's step bar uses the app's document purple in both
  themes.** Its current step was a stronger purple with white text; in dark mode
  it is now a lighter purple with a dark number, like the other imports' bars.
  (#1184)

### Fixed

- **Deleting a large project takes seconds instead of minutes, and the
  confirmation says what is being deleted.** A project with hundreds of coded
  interviews or a survey of over a hundred thousand records took from one to
  eleven minutes to delete and could use several gigabytes of memory; it now takes
  10–30 seconds. The confirmation names the project and what it holds, offers to
  archive it instead, and while it works says what it is doing and how long it has
  taken; it says "Deleted …" when done. If Mixed Measures does not answer it says
  so, rather than "Something went wrong" while the delete went on to finish.
  Replacing a project from an imported file deletes the old copy the same way.
  (#1035)
- **While a project file is being imported, pressing Escape no longer closes the
  dialog with the import still running unseen.** The dialog says what it is doing
  and how long it has taken, and says why when a file is refused rather than
  "Project import failed". (#1035)
- **Linking a dataset's records to participants by an ID variable no longer
  freezes the app, and asks first.** On a survey of 122,382 records it held every
  other screen for over a minute; it now takes a few seconds while other work
  carries on. Before it starts, it says how many participants it will create, how
  many records it will match to people already in the project, which records will
  stay unlinked and why; the result stays on the page until dismissed. It no
  longer says the link failed while the link goes on to finish, and pressing it
  twice no longer starts it twice. After any link or unlink, the record picker
  on the Participants page stops offering a record that was just linked. (#1054)
- **Choosing a dataset record for a participant works on large surveys.** On the
  Participants page, *Link to dataset* used to load every record of the dataset at
  once — on a survey of 75,699 records it froze the app for over a minute and never
  finished. It now shows 50 records at a time, best matches first, with *Show 50
  more* for the next 50, and a search still reaches the record ID and every answer
  the record holds. When
  the match is in an answer the row does not otherwise show, the row says which
  question it was and quotes the words. If a record can't be linked — someone else
  took it a moment ago — the picker says why instead of "Something went wrong",
  and shows the record as taken. (#1053)
- **Importing a colleague's codings no longer assumes that a coder with the same
  name is the same person.** Every copy of Mixed Measures starts with a coder
  called "Researcher", so a colleague's file was matched to your own coder unless
  you noticed and changed it — and importing then replaced that coder's choices in
  code sets and their ratings. A name that matches an existing coder now starts
  unanswered: the page says who that coder is and how many codings they hold, and
  Import waits until you choose. Choosing them is one click. (#1193)
- **On the Participants page, a search that matches no one no longer offers a
  "Select the 0 participants shown" box** that did nothing; it is switched off
  until a search shows someone. (#1165)
- **A role is filled in from a linked record only when the record holds one.**
  Linking a record to a participant with no role copies the record's role answer
  — and it copied "N/A", a code the variable declares missing, spaces around the
  answer, or an answer longer than a role can hold. Those are now skipped or
  trimmed, and with two role variables the first one is used every time. (#1054)
- **Correlations, scatter plots and Comparisons always use a variable group's
  scale score.** A variable group can hold more than one group aggregate — for
  example one with some answers excluded, made when a chart's excluded answers
  carried over to the Group Aggregate view. These pages could mix that
  aggregate's per-record values into the scale score, so a correlation or a group
  comparison could rest on the wrong numbers. The same mix-up could add a second
  score column for one group to the Data view and the exported R data, set the
  scale score badge on the Variable Groups page from the wrong aggregate, and stop a
  group's rename from renaming its scale score. All of them now use the one scale
  score. (#1177)
- **The variable group picker on the Quantitative Analysis page names the group's
  scale score instead of listing every group aggregate as a choice.** The list of
  options changed nothing on the chart, and with only an aggregate that excluded
  some answers it hid the *Create scale score* button. (#1179)
- **Saved charts, tests and scale scores are now marked out of date whenever the
  data behind them changes.** The app shows a saved result without recalculating
  it until something marks it out of date, and several actions changed the data
  without doing so: recalculating a computed variable; deleting a variable or a
  dataset (for the variable groups that kept other members); re-deriving or
  re-keying a recode; merging a project file that brings new responses into a
  dataset both projects share; the repair of reverse-scored recodes that runs when
  the app starts; changing a demographic variable's type, subtype or short name,
  which decides how another dataset's records are grouped; pairing or unpairing
  variables across datasets (for the variable group's reliability test); moving a
  variable to another group on the Variable Groups page (for the group it left);
  and renaming a dataset (for charts grouped by dataset). Each now marks what it
  changed. (#1168, #1172)
- **Deleting the variable a saved statistic is split by now removes that
  statistic and its tests**, as deleting the variable it measures already did. It
  used to become a statistic of the whole sample that kept the old per-group
  numbers. (#1168)
- **Deleting a variable group's last remaining variable now removes the group's
  saved statistics and tests too**, instead of leaving them behind where
  computing one failed. (#1168)
- **Adding or removing a variable group's members, or moving a variable to another
  group, no longer marks the members' own statistics out of date.** Their numbers
  cannot change, so a test on one of them no longer shows a false marker. (#1149)
- **Changing the type of many variables at once is no longer reported as
  failing while it succeeds, and needs far less memory.** Changing 40
  variables of 100,000 records each took about 40 seconds — past the point
  where the app stopped waiting and reported a failure, while the change went on
  to finish — and held up to 1.3 GB of memory; the app now waits for it to
  finish, and it stays near 140 MB however many variables are selected. The
  Variables view now shows the wait — "Changing the type of 12 variables — 8s
  elapsed." — and says why a change is refused. A response edited while the
  change runs keeps the number its new type gives it. (#1145)
- **Delete confirmations now say what else the delete removes.** Deleting a
  variable or a dataset names the saved statistics, and counts the saved tests,
  that go with it, and names the variable groups it recalculates or removes.
  When the delete would be refused — a computed variable uses the variable, or
  a group would be left with unpaired variables across datasets — the
  confirmation says so before you press Delete, and Delete stays unavailable
  with the reason. (#1175)
- **Correlations, scatter plots and Comparisons say when a variable group's
  scale score is out of date**, beside a *Recompute scale scores* button. They
  show the stored scores without recalculating them, and used to give no sign
  that those predated a change to the data. (#1176)
- **The "out of date" markers can now be read by screen readers and seen
  against light backgrounds.** They carried only hover words or the word
  "stale", used a pale amber that failed contrast on light backgrounds, and
  pulsed even with reduced motion turned on. They now say what is out of date
  and what fixes it — "Out of date — recompute" on a computed variable, "Out of
  date — compute it again" on a saved test — to screen readers and on hover, use
  a darker amber in the Data view and in Analysis, and hold still when motion is
  reduced. (#1174, #1261)
- **Transcripts saved by Excel as "CSV UTF-8" import alongside other
  transcripts.** Excel starts such a file with an invisible marker, which the
  transcript import kept as part of the first column's name, so a batch mixing
  an Excel-saved transcript with another stopped at *Missing required columns:
  Speaker ("Speaker")* — two names that looked the same. (#1181)
- **A comma inside a transcript's text that isn't in quotation marks is now
  reported.** It split the row there, so the turn imported cut short at the comma,
  without a word. The preview now counts such rows and names the first ten by line
  before you import, and the import repeats them in its warnings. A row with fewer
  values than headings, or a line of only spaces, no longer stops the preview with
  an error, and when two columns share a heading the first one is read. (#1181)
- **With several transcripts, the import names the file it could not read, and
  stops for it.** A file that could not be read was noted beside it, the import
  went on, and it was sent anyway; the message never said which file. It now names
  the file — and the line, where the problem is on one — stays on the column step
  with a *Remove* button for it, and the dataset import names each unreadable file
  in the same way. The full message is shown in the results list instead of being
  cut short. (#1182)
- **The import buttons keep keyboard focus while they work.** *Next*,
  *Continue* and *Import* on the transcript import, *Import* and the column
  chooser's *Continue* on the dataset import, and *Select File* and *Append* on
  the append page used to become unavailable while working, so a message that
  the file could not be read arrived with focus lost from the page. (#1182)
- **Four kinds of refused project file no longer leave a safety copy
  behind.** Merging or overwriting a project saves a full copy of it first; four
  of the reasons a file is refused were checked only after that copy was saved,
  so each refused attempt left one more copy in the backup folder. They are
  checked first now. (#1150)
- **A project file with a variable group whose variables in different datasets
  were never paired is refused at import, as intended.** The check read a field
  the export does not write, so it never ran, and the file imported with a
  variable group whose scale score could not be computed. (#1183)
- **Coding Import gives each new coder the name typed for it when that name is
  free.** With a coder called "Alice" already there, naming one new coder
  "Alice" and another "Alice (2)" made "Alice (2)" and "Alice (2) (2)"; the
  first now becomes "Alice (3)", and the page says so before you import. Two
  names in the file that are to become one new model coder are no longer refused
  as different configurations when the same settings were typed in a different
  order. (#1150)
- **A web address holding an impossibly large id gets a clear refusal instead
  of a server error.** (#1128)
- **The Mac app includes the licence notices of Electron and Chromium, the
  software it runs on.** Their licences ask for the notices to travel with every
  copy; the Windows and Linux installers already carried them, and the Mac app
  now has them too, inside the app. (#1122)
- **When the app cannot find its encryption key, it says how to start fresh
  without putting anything at risk, and names the folder.** It used to suggest
  moving only the database file aside. That leaves the old projects' documents,
  recordings and backups in place, where a fresh start reuses their places: a
  new project's recording could replace an old one, and deleting the new project
  could remove the old one's files. The message now says to quit, rename the
  whole data folder and keep it. A key file that opens but no longer holds a
  valid key now gets the same advice instead of a one-line diagnosis (one the
  system keyring cannot unlock at all still gets the earlier message), and the
  message for an unavailable system
  keyring no longer suggests a recovery key, which cannot be stored without the
  keyring. (#1185, #1120)
- **When the database will not open, the message now says why and what to do.**
  It used to end at the database engine's own words ("file is not a database").
  It now tells apart a database another program has open, one the app is not
  allowed to read, and one that is damaged or was copied from another computer;
  says that nothing has been changed; and, for a damaged or copied one, says to
  keep the
  file and the backups and where to ask for help — privately, and never with
  your recovery key. (#953)
- **A project file from an earlier version no longer warns that some data may
  not import correctly.** Every file made with 1.5.3 or earlier — the website's
  example project among them — opened with that caution, though an older file
  imports completely. The confirmation now says which version made the file,
  as a plain fact. (#1117)
- **The recovery key no longer says it is how you move to a new computer.** The
  saved recovery-key file and the note under *Save recovery key…* in Settings
  both said so; a backup opens only on the computer that made it, and moving
  projects is what *Export Project (.mmproject)* is for. Both now say that.
  (#1120)
- **The Software update setting says what an update check sends.** It said a
  check sends "this app's version and platform … nothing else". The update
  library sends no version, and adds a random identifier it keeps for this
  installation; no project data is sent. The README and SECURITY.md now say the
  same. (#1288)
- **The step bar at the top of every import fits a small window and says which
  steps are done.** On a narrow window the bar of a multi-file transcript import,
  or of a multi-file dataset import that asks you to choose columns, ran past the
  edge of the page; now every import's bar shows the current step's name with a
  circle for each of the others, and shows every name when there is room. A screen
  reader hears each finished step as "completed". The bar no longer shows every
  step as not started on a screen it does not list (a single-transcript import
  that ends with warnings, a single document while it imports), and *Start empty*
  in the observation import no longer shows *Confirm clips* — a step it skips — as
  done. (#1184)
- **Choosing the wrong file as a recording names the file.** All four places a
  recording is added — the observation import, the transcript import's recording,
  and *Attach Recording* on the conversations list and in the coding workbench —
  said only which formats are accepted, and checked a file's size before its type.
  They now say *"“notes.pdf” is not a recording file"* and what a recording can
  be (or that it is over the limit, with its size), and the limit reads "4 GB"
  wherever it is stated.
  Dropping several recordings where one goes takes the first and says which were
  not added. (#1161)
- **The observation import keeps your place while it works and says when a
  preview is refused.** *Preview clips*, *Create observation* and *Cut clips* no
  longer drop keyboard focus to the top of the page while they run, and a refused
  preview or cut is announced. (#1195)
- **The analysis sidebar is usable in a small window.** On both analysis pages
  the sidebar was about 136 pixels wide at 640×360; on the Quantitative page a
  variable group's name read a word per line and *Create scale score* wrapped to
  three lines. It now
  keeps at least 200 pixels, holds its width when the window is resized, and the
  group's checkbox is named after the group for screen readers. (#1180, #1169)
- **Automatic backups are taken on short sessions too.** The first automatic
  backup came only after Mixed Measures had stayed open for four hours, and on
  Windows closing the app takes no backup — so someone who worked in one- or
  two-hour sittings on Windows could have no automatic backups at all. Now a
  backup is taken a couple of minutes after the app opens whenever the last
  automatic one is more than four hours old, and every four hours while it stays
  open; opening and closing the app often still takes at most one automatic
  backup every four hours, so the automatic ones are not used up. *Backup now*
  counts as the latest automatic backup, so the next one comes four hours after
  it. The "next
  automatic backup" time in Settings and the top bar is now when it will actually
  be taken; it could show a time that had already passed. (#1186)
- **A restore that stops before changing anything now says so, and why.** If the
  backup could no longer be read when the restore began — changed or damaged since
  its preview — it said only "Invalid backup: not a valid ZIP file"; a damaged part
  inside a backup, a full disk while checking it, or another program writing to the
  database was reported as a technical error, mostly without saying that nothing
  had changed. Each now says what stopped the restore, that nothing was changed,
  and where the copy of your data it saved first is, when it got that far. The
  preview of a backup with a damaged part inside also says so, instead of
  "Internal Server Error". (#1140)
- **A restore whose database swap fails no longer loses a recent change made by
  another program.** If another program — a second copy of Mixed Measures or a
  database tool — had the database open on macOS or Linux, the restore deleted the
  database's working files before replacing it, so if the replacement then failed,
  a change that program had just saved could be lost. The files are now set aside
  and put back, and the restore says that nothing was changed. (#1140)
- **"Restore failed partway" names the backup to recover from the way Backup
  history shows it**, instead of by a file name whose time was in UTC and so
  differed from every row in the list. (#1140)
- **Backups no longer carry a recording that was still being uploaded.** A
  half-written recording file was included in every backup, including automatic
  ones that leave video out, and a restore put it back as a stray file. (#1160)
- **The restore confirmation fits the window.** On a small window its heading and
  the sentence saying which backup ran off the top of the screen and its buttons
  off the bottom, with nothing to scroll; with many projects it did so on an
  ordinary window too. It now scrolls inside itself, keeps its buttons in view
  while the restore runs, and after a failure moves to *Close*, so pressing Enter
  again no longer starts a second restore. (#1139)
- **After a restore that stopped before changing anything, *Restore* stays
  available to try again; after one that failed partway it is withdrawn,** and the
  message names the "Before a restore" backup to return to by the time Backup
  history shows. "Restored" now says to reload, since nothing reloads until you
  press the button. (#1140, #1139)
- **The restore preview counts recordings, not files.** It showed "Documents 69"
  above a list of projects holding 4 documents, and counted canvas images as
  recordings. The file count is gone, *Recordings* counts recordings, and one line
  says what the backup holds in all. The time the backup was taken is written as
  Backup history writes it, and each project is described in full words with
  thousands separators. (#1160, #1164)
- **The withdrawal and delete confirmations on the Participants page fit a small
  window**, and *Back up and remove* stays in view while the withdrawal runs. They
  name the person — "Remove Amara Okafor’s
  data? (E-01)" — and screen readers now hear the delete confirmation's list of
  the data that stays in the project. (#1139)
- **The withdrawal and delete confirmations check what would be removed each time
  they open**, say "Checking what would be removed…" until they know, and only
  then let you confirm. Opened just after a document was made about the person,
  they could leave it out — the delete confirmation then said the delete removed
  "the record only". The participant panel re-reads when it opens, a rename updates
  it, and setting a document's subject or importing conversations refreshes it.
  (#1152)
- **The next automatic backup shows its date when it is not today**, in Settings
  and in the top bar; with no backups yet, Settings says when the first one is due.
  (#1186)
- **Checking a backup from Backup history shows the wait on that row**, not on
  *Restore from a file*, which nobody had pressed. (#1162)
- ***Restore from a file* refuses a file that is not a `.mmbackup` before
  uploading it,** and says why under the button; a project file is pointed to
  *Import Project*. It used to upload the whole file first and then answer
  "Invalid backup: not a valid ZIP file" or "missing database.db". (#1163)
- **Backup & Data says what it means.** Both *On quit* backups claimed to be from
  when Mixed Measures "last" closed; the help called *Backup now* "an extra fresh
  snapshot" though it takes a place among the automatic backups (and now moves the
  next one); the upload limit read "500.0 MB". The help no longer runs off a short
  window. (#1164)
- **Pressing Space in the data grid's participant search types a space.** After
  an arrow key — or with the pointer resting on a name — Space linked the
  highlighted participant to the record instead — replacing any link it had —
  with no message. Enter still picks the highlighted name. (#1197)
- **Duplicating an archived project asks first**, as duplicating an active one
  does — a copy has its own identity and cannot be merged back. The project cards
  show large counts with thousands separators. (#1198)
- **A computer clock set back no longer deletes the backup just taken.** After a
  clock was reset or moved back, the backups written while it was ahead looked
  newer than every new one, so each new automatic backup — and *Backup now*, and
  the backup taken before installing an update — was deleted the moment it was
  written while the app said it was saved, and *Download Backup* failed. The
  backup just taken is now always kept, and one dated in the future is the first
  to go. The same holds for the copy of the database taken before an upgrade and
  for canvas snapshots, where restoring a snapshot could lose its own undo point.
  A backup dated more than an hour later than the computer's clock no longer reads
  as "Last backup: just now"; when every backup is dated that way, Settings and
  the backup icon say so. (#1199)
- **After importing, replacing, creating, duplicating, deleting or merging a
  project, its pages show the project as it now is.** A page opened soon after
  could show the replaced copy — or, because a new project can reuse an old one's
  number, a deleted project's name or text — until it reloaded. (#1206)
- **Import Project and Import codebook refuse the wrong kind of file straight
  away, and say why.** A backup, a codebook, a whole project or an over-size file
  is named for what it is, with where it belongs, before anything is uploaded. A
  project file in a newer format than this version reads now says to update,
  instead of "Invalid project file" (Merge said it "could not be read"), and a
  codebook import given the wrong file says so instead of an unexplained error.
  Import Project and Export codebook keep keyboard focus while they work, and
  Import codebook shows that it is busy. (#1203)
- **With no backups yet, the backup icon says when the first automatic one is
  due.** (#1210)
- **Importing a codebook says how many code sets it created.** (#1222)
- **A setting of the wrong kind is explained when Mixed Measures starts.** A value
  such as `0.5` for the automatic-backup interval, set on a server or in the
  computer's environment, stopped the app with a technical error; it now says which
  setting, what it holds and what it must be. (#1200)
- **A project import that fails no longer damages the recordings and documents of
  the project you kept, and a merge keeps your recordings.** If replacing your
  copy of a project, or merging a colleague's copy into it, failed partway — a
  damaged file, a full disk — a recording or document of the project you kept
  could be left empty or cut short while the project looked intact. A merge also
  replaced your recordings with your colleague's
  copies even when it succeeded. Now nothing on disk changes until the import has
  succeeded, and a merge adds only the recordings and documents of sources that
  are new to your project. A damaged project file or a full disk is refused in
  words that say nothing was changed. A new project imported after a deletion no
  longer takes over a recording the deleted project left on disk. (#1225, #1241)
- **A deleted project's history no longer appears in another project's Excel
  export.** The Audit Trail sheet could list the entries of a project deleted
  earlier — participants' identifiers included — when a new, imported or duplicated
  project was given the same internal number. A deleted project's entries now go
  with it, and Mixed Measures removes those an earlier version left behind when it
  starts. Replacing your copy of a project from a file keeps its history. (#1230)
- **When security software blocks Mixed Measures' engine from starting, the
  message says what to check** instead of "spawn EPERM". (#1236)
- **After you delete a conversation, document, observation or dataset, the next
  one you create no longer shows the deleted one's transcript, text, clips or
  records.** A new item can be given the deleted one's internal number, and its
  page showed what Mixed Measures still remembered of the old one — a quote made
  there could land on a passage you never saw. The count in the top bar now also
  updates after a conversation or a dataset is deleted. (#1226)
- **When a merge is refused, the Merge page says why,** in Mixed Measures' own
  words, instead of "Merge failed". If Mixed Measures did not answer, the page says
  it is not known whether the merge finished and what to check, instead of
  offering to merge the same file again. (#1232)
- **Reordering a variable group's items marks its saved split-half test out of
  date, and the R export splits the items in the group's order.** The order
  decides which items fall in each half, so a reorder changed the result while the
  saved test still read as current. The R script split the items in the order the
  variables were created, so after a reorder — or whenever the two orders differ —
  it reproduced a different coefficient from the one the app showed. (#1228, #1244)
- **The R data export and the record × variable matrix say when a scale score is
  out of date.** A score whose answers changed after it was computed was exported
  without a word, beside the item columns it no longer agrees with. The R script's
  notes now name such columns, and in the matrix file an out-of-date column's
  heading ends "(out of date)". (#1229)
- **Importing a project file as a new copy no longer shows "Working…" on
  *Overwrite my copy*.** The button you pressed now shows that it is busy. (#1258)
- **Removing a transcript that Conversation Import refused also removes its
  message.** The message stayed on screen after the file had gone, still asking
  you to remove it, and could follow you onto the next step. Keyboard focus now
  moves to the next file's *Remove*, or to *Continue* (*Next* on the first step),
  instead of being lost. (#1259)
- **The Variable Groups page shows a variable group's items in the order you
  set.** It listed them in the order they were added to the group, so moving an
  item seemed to do nothing, and a second move undid the first. That order decides
  how a split-half test divides the items, and the R script follows it, so the
  order the results use is now the one on screen. (#1260)
- **For screen-reader users:** a saved test's *Compute* and *Delete* buttons say
  which test they act on (#1281); the *Add Statistical Test* dialog's group and
  metric pickers have names (#1282); and on the Variable Groups page the rows
  count from 1, with each row's reorder control naming its variable and saying
  "Move" rather than "Drag" (#1283).

### Security

- **Updated the library that reads a recording's length** (tinytag 2.2.1 → 2.3.2).
  The old version could get stuck forever on a deliberately malformed M4A file
  (CVE-2026-104266) — when attaching it as a recording, or when Mixed Measures
  starts and fills in recording lengths it does not yet know. The new version also
  reads an MP3's length more accurately: the old one could read it slightly long,
  by about five seconds on a 47-minute recording. Lengths already stored are not
  changed. (#1257)

## [1.5.6] - 2026-10-09

### Changed

- **The Mac app now needs macOS 14 (Sonoma) or later, and says so.** Version
  1.5.5 stated macOS 12, but the statistics libraries inside it were already
  the editions built for macOS 14, and one of them loads as the app starts — so
  on macOS 12 or 13 it most likely did not start. The app and its update feed now
  state macOS 14, and every Mac build checks each file inside it against that
  number before it can be published. A Mac on an older version is not offered
  the update — its update check simply finds nothing to install — and every
  Apple Silicon Mac can be updated to macOS 14. (#1118)

### Fixed

- **The crash message's *Copy details* button no longer closes the app in the
  same click.** It used to copy and quit at once, which took the message — and
  the folder it asks you to deal with — off the screen, without confirming
  anything was copied; on Linux the copied text could also vanish as the app
  closed. Now the message comes back with "The details are copied" above the
  details, and only *Quit* closes it. (#1100)
- **Saving the recovery key opens in your Downloads folder on every system.**
  It used to open wherever the system chose, often the last folder you used.
  It now opens in Downloads, the standard folder least likely to be synced to a
  cloud service. On Windows the file is kept out of the recent-files list; on
  Linux you are asked before an existing file is replaced; on a Mac the dialog
  says what the file is for. (#1100)
- **A withdrawal now accounts for the documents about the person.** When a
  document was marked as being about a participant, the report of what traces
  back to them left the document out, so the Participants page could say
  "Nothing else in this project is linked to this participant" about someone a
  document is about. The report now lists those documents. The withdrawal
  confirmation now says the document stays in the project, unlinked, and has to
  be read, because a document about someone can also be their own words. The
  message after a withdrawal counts the documents it unlinked. In every release
  since 1.5.2. (#1123)
- **The Participants page no longer lists a document's subject under "No
  linked sources".** That filter is where people go to tidy up unlinked
  records, and deleting from it silently removed the document's link to its
  subject. Documents now count as a link. The table shows what each person is
  linked to (conversations, dataset records and documents), the details panel
  lists the documents about them, and a bulk delete says how many documents will
  lose their subject. In every release since 1.5.2. (#1110)
- **The Participants page fits a small window.** In a narrow window the table
  scrolled the whole page sideways and an opened participant's details were
  drawn over it. The table now scrolls in its own box. The details sit beside
  it when there is room and below it when there is not. (#1088)
- **The participant details panel can be reached and left from the keyboard.**
  Opening a participant with Enter now moves you into their details, where it
  could take dozens of Tab presses to arrive. Closing them returns you to their
  row instead of the top of the page. Pressing Escape in a confirmation over the
  page no longer closes the details behind it as well. The panel's dataset
  picker, colour buttons and *Unlink* buttons now say what they act on. (#1091,
  #1124)
- **Deleting every unlinked participant through the filter no longer leaves an
  empty page with no way back.** The filter buttons stay while the filter is on.
  The lone *All* button no longer appears just because something is selected,
  and choosing a filter no longer clears your selection. (#1090)
- **The three places you search for a participant now read the same**, and the
  data grid's search box now has a label of its own, rather than borrowing its
  grey hint text. (#1092)
- **The rating number on a coded chip is easier to read.** Its background now
  darkens or lightens away from the number, rather than toward it. On the
  default grey chip the number went from 3.2:1 contrast to 7.8:1. (#1115)
- **A large backup with recordings can be restored from Backup history.**
  Restoring from the list refused any backup whose contents unpack to more than
  20 GB. That ruled out the full backups that carry video — including the
  "Before a restore" copy that a failed restore tells you to restore. Backups
  listed in Backup history are no longer held to that limit; a file chosen with
  *Restore from a file* still is. The restore preview now warns when the
  computer does not have the free space to unpack the backup. In every release
  since 1.5.4. (#1036)
- **A restore swaps the database in with one step on every system.** On
  Windows a restore copied the backup's database over the live one instead of
  swapping it in, so a full disk or a quit partway through could leave the
  database damaged. It is now unpacked beside the live database and swapped in
  with a single rename. (#1036)
- **A restore that stops before changing anything now says so.** When a backup
  could not be unpacked — a damaged file, or the disk filling up — the message
  said the restore had "failed partway" and told you to restore the copy of
  your data it had saved, when nothing had been changed. It now says the
  restore stopped before replacing anything, and that the copy it saved first
  can be deleted if you want the space back. (#1036)
- **A backup or restore stopped by quitting no longer leaves files behind for
  good.** On Windows, quitting stops Mixed Measures at once. Quitting there
  during a backup left a full copy of the database in the system's temporary
  folder and a hidden partial file in the backup folder, and nothing ever
  removed either; the same happened on any system when Mixed Measures was forced
  to stop. Backups, restores and previews no longer use the system's temporary
  folder. What a stopped backup or preview leaves is removed the next time
  Mixed Measures starts, or before the next automatic backup, once nothing has
  touched it for an hour. The documents and recordings a stopped restore had
  unpacked are still cleared by the next restore. Recordings that a stopped
  restore had set aside are put back the next time Mixed Measures starts,
  rather than at the next restore. (#1080)
- **A restore cannot start while an earlier one is still finishing.** On a Mac
  or on Linux, closing Mixed Measures during a restore leaves that restore
  running in the background, and a restore started after reopening could
  interfere with it. It is now refused with nothing changed, and the message
  says to close Mixed Measures and wait for the first one to finish. (#1142)
- **Backups of a large database finish sooner.** The database inside a backup
  is now compressed with a faster setting. On a 469 MB database the compression
  took 4.1 seconds instead of 11.4, for an archive about 7% larger. The backup
  taken when you quit on a Mac or on Linux also finishes sooner, and an
  automatic backup keeps a restore waiting for less time. (#1080)
- **"Restore complete" stays on screen until you reload.** Reconnecting to a
  network, or waking a laptop, while a restore's result was showing reloaded
  the page and took the message with it. An automatic backup that gave way to
  a restore is now tried again five minutes later, not at the next scheduled
  time. (#1084)
- **Backup history shows when each backup was really taken.** Backup history
  showed each file's last-changed date, so copying the backup folder to another
  computer could make every backup show the time of the copy. The time now
  comes from the backup itself, and it matches the time the restore message
  gives for the copy of your data it saved first. (#1039)
- **"Show all" in the list of safety copies keeps your place.** The list
  vanished while the rest loaded, and keyboard focus fell back to the top of
  the page. The list now stays, says it is loading, and moves focus to the
  first copy it adds. (#1038)
- **Checking a backup file from another computer no longer freezes Mixed
  Measures while it runs.** (#1125)
- **`MM_AUTO_BACKUP_INTERVAL_HOURS=0` now turns automatic backups off.** It used
  to take backups in a tight loop. A negative value, or an
  `MM_AUTO_BACKUP_MAX_COUNT` below 1 (at 0, every automatic backup was deleted
  as soon as it was written), now stops Mixed Measures at startup with a message
  saying what to set. *Settings › Backup & Data* states the schedule the
  installation actually runs. These settings are for a server or Docker
  install; the desktop app does not set them. (#1043)
- **The Content tab keeps your place when you load more.** Pressing *Load more*
  under a code's passages replaced the whole list with "Loading coded
  passages…" until the next page arrived, so you lost where you were reading. The new passages are
  now added below the ones already showing. The document segments and
  observation clips sections now page too: each stopped at its first 200 with
  no *Load more* and nothing saying the list was cut short, and a code with few
  conversation passages offered no way to see the rest of its documents or
  clips. Every section now says "Showing 200 of 260" while it has more. A fifth
  *Load more* on a code with more than 1,000 coded passages or texts used to
  fail outright. (#968, #969)
- **The Content tab's search says what it searched.** It searches only the
  passages already loaded, but read "12 matches of 1,040 segments" as though it
  had searched all of them. It now says "12 matches among the 200 loaded of
  1,040 passages — load more to search the rest" while more remain. (#968)
- **Text Coding no longer shows the previous filter's results as current.**
  While a new search or filter loads, the rows from the last one stay on screen
  so you don't lose your place, but they are now dimmed and marked busy, and
  the line below says "Updating for the new filter…" instead of the old count.
  The *Load more* button there keeps keyboard focus while it loads, and a page
  that fails to load now says so. (#1038)
- **The coding import's *Import* button counts what you have chosen to
  import.** It counted every importable row in the file, including the rows of
  names set to *Do not import*, so it could promise "Import 10 codings" and add
  6. For that file it now says "Import 6 rows", and the summary at the top of
  the step says how many more rows belong to names you are leaving out. With
  every name left out, the button is off and says why. (#1099)
- **The coding import's finished screen counts every coding added.** Code-set
  values were counted separately as "Set selections", so a file with one plain
  code and two set values finished as "Codings added 1 · Set selections 2". It
  now says "Codings added 3 — including 2 code set values", and re-importing set
  values you already had counts as "Already there" rather than as new work.
  (#1066)
- **The coding import's list of problems reads properly.** It put each count
  in front of its reason, giving "2 two different ratings" and "4 coder not
  imported". It now reads "two different ratings (2)". (#1089)
- **The coding import shows its three steps**, as every other import page
  does. (#1010)
- **Dataset Import says how long the import itself will take.** On a large
  file it announced the reading estimate (about a third of the import's) as the
  import began, and after a long preview it could announce "Still working — 40
  seconds elapsed" the moment the import started. Changing worksheet on the
  settings step said "Importing…" while it only re-read the sheet; it now says
  "Reading…". A worksheet that cannot be read now gets the same plain message as
  any other file problem. (#1010, #1038)
- **The import pages agree with each other in small ways.** The conversation
  and document pages now name their file types inside the drop zone, as the
  other import pages do; the merge page
  states its 500 MB limit; Observation Import says "1 clip" rather than "1
  clip(s)"; and after an append, the participants line now matches Dataset
  Import's — it no longer prints "0 matched", it gives the reason for each group
  of records left unlinked, and it warns when none of the IDs matched the people already in the
  project. Append's result no longer shows an internal batch ID. (#1010)
- **"Jump to uncoded" no longer ends in an emoji.** The ⏭ symbol could show as
  an empty box on a system without an emoji font, and screen readers read it as
  part of the button's name. It is now a drawn icon. (#967)
- **A jotted note now records the page it was written on.** Notes jotted on a
  document, an observation, the Codebook, Ratings, Participants and several
  other pages were saved as coming from "Project overview". They now take the
  page's breadcrumb, such as "Documents › Field notes", and the jot box shows it
  as "From …". A note jotted on a conversation, dataset or canvas whose name is
  close to the 255-character limit no longer fails to save. Notes already saved keep the label they were given.
  (#1002)
- **The Save dialog for an export is titled with the file's name** on Windows
  and Linux. It was titled with an internal address such as
  "blob:http://127.0.0.1:53325/…". (On a Mac the dialog has no title.) (#1051)
- **A rating given just after a change to the conversation is no longer
  overwritten on screen.** On the conversation workbench, rating a code while
  the transcript was refreshing — straight after choosing a code-set value,
  merging, splitting or quoting — could show "not rated" over a rating that had
  been saved, until the next refresh. (#1059)
- **The Machine layer works in Text Coding's cross-analysis.** Choosing it sent
  people's coding instead and switched the control back to *Coders*. It is also
  offered only in a project where a model's codings were imported, rather than
  in every project once any project had them. (#1038)
- **A backup whose project list could not be read now says so.** The restore
  preview showed no projects at all, which read as an empty backup. A backup
  made from this version on says the list could not be read when it was made,
  and that the backup can still be restored. An older backup cannot tell this
  apart from one with no projects, so its preview is unchanged. (#1039)
- **Archiving a coder, or bringing one back, now updates the saved consensus.**
  An archived coder's coding does not count towards consensus, so archiving one
  changes the consensus of every passage they coded alongside someone else — and
  bringing one back changes it the other way. Neither Settings, the coding
  import's *bring back* option nor a project merge (in the coder's other
  projects) marked those passages, so the
  saved consensus kept the old answer while the Reconciliation tab showed the new
  one. They are now updated in the background; on a very large project this can
  take a while, during which the Reconciliation tab says how many updates the
  saved consensus is behind, and each press of *Recompute consensus* catches up
  as many as 10,000 of them at once.
  (#1074)
- **A code in one code set that is grouped with a value of another set now
  counts where it is read.** Such a code is recorded as that other value, so it
  is a choice in the OTHER set. Applying it used to clear the coder's choice in
  its own set, where it counts for nothing, and leave the other set holding two
  values; choosing a value of its own set removed it. It now replaces the
  coder's value in the set it counts in, its own set's control no longer offers
  it, and a coding import judges it the same way whatever order the file lists
  its rows in. (#1081)
- **Undoing a code-set choice after the set changed no longer leaves both
  values.** If the set was deleted, or the replaced value was taken out of it,
  between a choice and its undo, the undo put the old value back without taking
  the new one off — while the conversation page showed only one. (#1081)
- **Merging codes says when it gave a coder two values of a code set.** Merging
  a code into a value of a set can leave a coder holding that value and another
  one on the same passage, which the set's agreement figures leave out. The merge
  now warns, naming the set and how many passages. (#1081)
- **The exported R script reproduces Cohen's kappa and percent agreement on an
  installation with more than two coders.** The script printed "NA" for both
  wherever anyone else had a coder on the same installation — even someone who
  never opened the project — while the app showed the numbers. Its reliability
  files now hold only the coders who coded the shared material, so its rule for
  when kappa applies matches the app's. (#1039)
- **The background consensus update can no longer take longer and longer.** If
  some updates kept failing, every one of them was retried on every pass, so the
  work grew with each pass. It now retries a fixed number per pass, taking turns
  so that each is still retried. (#1039)
- **A file that cannot be read now says which line, and why.** Importing a
  dataset saved with old Mac line endings, or holding a value longer than
  131,072 characters — usually a quotation mark that was never closed, with a
  long stretch of the file after it — said only "Unable to parse CSV file". The
  coding import failed with a server error on the same files, including its own
  coded-segments export when a passage was longer than that. Each now names the line
  and the likely cause, and the coding import says which columns it reads, so a
  long passage in a column it does not read can simply be deleted. (#1083)
- **A line of spaces in a dataset file is no longer counted as a respondent.**
  In a file with two or more columns, a line holding only spaces or a tab — often
  left at the end by a text editor — became an extra, empty respondent, which
  changed response rates. It is now read as the blank line it is. In a
  one-column file it still counts, because there it can be someone's empty
  answer. (#1083)
- **A coding import no longer applies a value the file contradicts when two
  names are one coder.** With "Alice" and "alice" imported as one coder, a file
  giving Alice two different values for a passage and alice one of them applied
  alice's value as if nobody disagreed. All three rows are now left out, and the
  list says why. (#1082)
- **Two names given the same new coder's name become one coder.** Typing one
  name for two names in the file made two separate coders — the second numbered
  "(2)" — with nothing said. They are now one new coder, and each row says so; a person and a
  model, or two model configurations, cannot share a name and the import waits
  for different names. When a new coder's name is already taken, the page now
  says what the coder will be called instead, and how to add the codings to the
  existing coder. (#1082)
- **Imported codings show at once in a conversation you had open.** The
  conversation's codings could take up to a minute to appear after an import.
  (#1082)
- **A coding import accepts a code set named in other capitals.** Rows saying
  "stance" for the set "Stance" were left out as built against a different
  codebook, though the same file could name its codes in any capitals. (#1082)
- **A coding file whose coder column holds the wrong thing is refused with a
  sentence that says so.** A coder column holding a different value on every row
  — two column headings swapped, say — made the page list every row as a coder
  to match, which could freeze the window. More than 200 names is now refused,
  showing three of them and noting when the headings may be the wrong way round.
  (#1076)
- **The coding import's refusals stay on the page.** A refused file or import
  was a message that disappeared after four seconds; it now stays beside the
  button, and the button keeps keyboard focus while the request runs.
  (#1076, #1083)
- **Saved statistical tests in an imported or duplicated project are marked out
  of date.** A test's result arrived reading as current, though it was
  computed by whichever version saved the file — for a reliability test, perhaps
  before a fix to the calculation. Imported tests are now marked out of date, and
  the import message counts them. Editing a metric's settings, or recomputing a
  metric that was out of date, now marks the tests saved against it as well.
  (#1039)
- **A project file cannot add a fake consensus layer.** No export includes the
  consensus layer, which the app rebuilds from the coders' own codings; a
  hand-edited file that listed one could have written its codings into it. Such
  a file is now refused with a sentence saying why. (#1039)
- **The Content tab shows every kind of source again.** Opening it from another
  tab of Qualitative Analysis kept only the last of the selections it fills in,
  so no code was selected and only one kind of source was shown — observation
  clips, in a project that has any. Deleting the material
  you were looking at also left the page pointing at the deleted material. (#1129)
- **The withdrawal confirmation reads out everything it shows.** A screen reader
  opening it heard its opening paragraph and then "Cancel": what will be removed,
  what will stay and the warning that the tool cannot finish the job on its own
  were on screen but not announced. They are now part of what the dialog says
  when it opens. "Their 1 turn stay in place" now reads "stays". (#1131)
- **Linking a participant to a dataset record keeps your place.** On the
  Participants page, linking or unlinking a record from the keyboard sent focus
  back to the top of the page; it now lands on the *Linked Datasets* heading. A
  record someone else holds is announced as "already linked to" them, and the
  summary of what would need removing for a withdrawal updates straight away.
  (#1130)
- **Backups are named the same way everywhere.** A backup taken with *Backup now*
  no longer says it was taken on the automatic schedule, and names such as
  "the before a restore backup" now read "the “Before a restore” backup".
  (#1132)
- **The dataset import keeps keyboard focus on *Next* when a file is refused**,
  instead of dropping it to the top of the page as the reason appears. (#1133)
- **An observation's page names it in the breadcrumb**, even when you open it
  from a link or reload it, so a note jotted there now names the observation too.
  When jotting, a screen reader now hears where the note will be filed. (#1134)
- **A coder badge no longer shows punctuation as an initial** — "Priya (lead)"
  reads "PL", not "P(". (#1135)
- **Opening Mixed Measures while it is already open no longer starts a second
  engine.** Clicking the shortcut a second time was refused a window, but it
  still started a second copy of the local engine on the same project data, and
  nothing ever stopped it: it could keep writing to the database, take its own
  automatic backups, and make every later restore fail on Windows. A second
  launch now only brings the open window to the front — or the startup screen,
  if the app is still starting. In every release so far. (#1141)
- **When the engine cannot be started, the message says why.** If the engine's
  file was missing or blocked — security software quarantining it is the likely
  cause — the app showed a raw "JavaScript error" box, waited a minute, and then
  reported that the engine "did not become healthy". It now says at once that the
  engine could not be found or was not allowed to run, names its file and where it
  should be, and says what to check. (#1143)
- **Refreshing the participant table marks the analyses built on it out of
  date.** The refresh rewrote score cells — and added or removed records — without
  telling the saved charts and tests that use them, so the analysis view went on
  showing the old number. A withdrawal had the same gap:
  the withdrawn person's responses were deleted but stayed inside saved results.
  Both now mark what they changed. (#1144)
- ***Group by* in Quantitative Analysis is now cleared when a selection makes it
  unavailable.** Choosing a variable group alongside a variable makes *Group by*
  unavailable, but the grouping stayed in the address, kept being used for the
  chart and was saved with it, while the control showing it was disabled so it
  could not be removed. (#1146)
- **The Codebook's *Reset filter* and a hide's *Undo* do what they say.** *Reset
  filter* left a minimum segment count in place, and *Undo* after hiding a code
  also cleared a search typed since and showed a second hidden code again. (#1147)
- **The saturation curve says what order its sources are in.** The axis title and
  the caveat under it — that sources are in the order they were added to the
  project, which may not be the order fieldwork happened in — were computed but
  never reached the screen. (#1148)
- **A record in the participant table can no longer be unlinked from the
  Participants panel.** That table keeps its own links, so an unlink only made the
  next refresh delete the record — and anything typed into the variables you added
  to it. The panel now says the link is kept for you, the table is no longer
  offered for linking, and the app refuses the change. (#1157)
- **The Participants panel no longer says Mixed Measures cannot remove a
  person's data.** It said there was "no erase function" and that everything would
  have to be removed by hand, beside the button that does it. It now says what
  the withdrawal removes and what it cannot do — find their name in other people's
  words, free-text answers, notes and memos. (#1136)
- **Coding Import says when it has already chosen a coder.** A name in the file
  that matches an existing coder starts with that coder chosen, under a sentence
  that said nothing was matched for you. It now says the coder is chosen and that
  pressing *Import* confirms it. A file with headings and no codings is now
  refused when it is checked, rather than reaching the next step with *Import*
  turned off and no reason. A list of missing columns now ends with "and", and a
  new coder's prompt asks whether it is a person or a machine, the words its
  choices use. (#1158, #1159, #1164)

### Security

- **Moved the desktop app to a newer, supported browser engine** (Electron
  42.11.8 → 44.5.1). Electron 42 stops receiving security fixes on
  2026-10-20; the 44 line goes on receiving them. It also includes Electron's
  fix for a page being reported as not responding the
  moment Windows wakes from sleep — the signal the app's own "The window is not
  responding" message listens for. VoiceOver users get the right line on a
  braille display in multi-line text fields, such as memos. (#1100)
- **Locked down how the desktop app can be started.** The installed app can no
  longer be run as a plain script engine, have code injected through an
  environment variable, or have a debugger attached — three ways another
  program on the same computer could otherwise act as Mixed Measures, which on
  a Mac holds the key to your encrypted data. On Mac and Windows the app also
  refuses to start if the code of its desktop shell — the part that opens the
  window — has been altered; the analysis engine and its screens, installed
  beside it, are not part of that check. (#1100)

## [1.5.5] - 2026-10-03

### Changed

- **The Coded Segments export now includes codings on interviewer turns, with an
  *Is Facilitator* column saying which rows they are.** The export left out every
  coding on a facilitator's turn without saying so, although the wide export
  beside it and the Excel workbook both include them — so a project's coding
  exported and imported back as another coder lost those codings. The new
  column, added at the end so every existing column keeps its place, reads
  "Yes" or "No" on a turn with a speaker and is blank for documents and
  observation clips. An analysis that should leave interviewer turns out can
  filter on it. (#1075)

### Fixed

- 🔴 **Opening a large linked survey no longer turns the window white.** After
  importing a survey that links each record to a participant — which can mean
  tens of thousands of participants — opening the dataset could make the window
  stop responding and then go blank. Every participant picker on the page was
  building its full list of participants, even while closed: in our test, opening
  a 20,000-participant dataset took 8 seconds and 1.8 GB of memory, and at
  122,000 the window ran out of memory. Pickers now build their list only when
  you open one, and show the first 200 participants with a note saying how many
  there are; typing a name or ID finds the rest, with an exact match listed
  first. The same dataset now opens in under a second. The "Who is this document
  about?" picker works the same way, always lists the document's current
  subject, and marks it for screen readers. (#1045, #1072)
- 🔴 **A five-point agree/disagree question imports as five points again.** When
  a file is imported, a column of answers like "Agree" and "Strongly agree" is
  matched to a known scale, and the scale decides each answer's number. Since
  version 1.0, a column holding all five standard answers was matched to the
  four-point scale instead. "Neither agree nor disagree" got no number, so
  averages and every other statistic left those answers out. "Agree" and
  "Strongly agree" scored 3 and 4 instead of 4 and 5, and the import screen
  called the midpoint a likely typo. Eight other scales did the same, among
  them five-point frequency ("Always" got no number), seven-point agreement and
  two of the five-point quality scales. A column where one answer was never
  chosen could lose another the same way. A column is now matched to a scale that numbers every answer
  whenever one exists. "Neutral" is recognised as the midpoint of three-, five-
  and seven-point agreement scales, and "Neither agree nor disagree" as the
  midpoint of a three-point one. A column whose answers were all numbered
  before is matched exactly as before. When some answers still have no number,
  the import screen now says so plainly, without guessing that they are typos.
  **Datasets you have already imported keep their numbers.** An affected column
  shows its unnumbered answers as missing on the Data Quality tab. To number
  them, open the column in the dataset's Variables view, open its recode rule
  (for example "4-point scale"), add the answer, set each answer's number and
  save; each answer keeps its text. Importing the file again also numbers it
  correctly. (#1102)
- 🔴 **Changing a number in *Value labels* can no longer change people's
  answers.** A variable's *Value labels* list each answer beside its number. On
  a column imported as words ("Agree", "Disagree"), changing the numbers there —
  say from 1–5 to 0–4 — gave every answer the label of the number it held, so
  each respondent's answer moved to another category, with no warning and
  nothing afterwards that looked wrong. Renumbering to numbers no answer held
  left the labels and the stored numbers disagreeing instead. Either change is
  now refused before anything is saved: the message under the list says which
  answers it would have changed, and points to the variable's recode rule, which
  renumbers answers and keeps each one as written. Rewording a label, labelling
  a column of plain numbers and adding an answer nobody chose work as before.
  **If you renumbered a text column in *Value labels* before this version,
  check its answers against your file** — the change left nothing in the data
  to show it happened. (#1104)
- **Pressing *Apply* under *Value labels & missing values* keeps keyboard focus
  on the button** while the change is saved, instead of moving it to the top of
  the page. (#965)
- **The Participants page opens quickly on a large project.** It showed every
  participant at once — at 20,000 it took about 26 seconds to open, and at survey
  scale it could stop the window altogether. It now shows 200 at a time with a
  count of how many there are and a *Show more* button, and has a search box for
  name, ID or role. Selecting all selects the participants shown, and *Delete
  selected* deletes only the selected participants on screen, naming them before
  you confirm. (#1052, #1072)
- **If the window does stop working, the desktop app now says so and offers a way
  back.** A window whose page had crashed stayed blank and white until the app
  was closed, with nothing to say whether any work was lost. It now shows a
  message that your saved work is safe, with buttons to reload the page, open the
  project list, or quit — and if the same page fails again straight away, it
  recommends the project list instead of reloading into the same failure. A
  window that stops responding offers to wait or to reload. (#1046)
- **Coding while the participant table updates no longer fails.** Creating or
  refreshing the participant table held the project's database for its whole
  run, so a coding saved meanwhile could fail with an error after 5 seconds —
  on every refresh once the table had a variable you added, and throughout the
  first creation. The table now does its calculation first and writes the result
  in short steps. On a project with 122,000 participants, creating the table
  went from nearly 3 minutes to about 30 seconds, and every coding saved during
  it went through. A rating given while the table refreshes now leaves it marked
  as possibly out of date, where before the refresh could clear that mark over
  the new rating. The page no longer gives up after 30 seconds while
  a large table is still being built — it said the table could not be created
  while the app went on to finish it — and the button says it is building.
  Pressing *Refresh scores* while a refresh is running no longer starts a second
  one, which could fail. (#1033, #1073)
- **Large projects stay responsive while the participant list loads.** Loading a
  project's participants stopped the app from answering anything else for as
  long as it took — about 15 seconds with 122,000 participants, which is why the
  Datasets list could look out of date right after a large linked import. It now
  loads in about 4 to 6 seconds without holding up other screens, and the dataset
  import no longer downloads the whole list just to check whether the project
  already had participants. (#1047)
- **Open-text answers that only begin with a phrase like "Not enough" or
  "Unable to" count as answers again.** Any free-text answer starting with one
  of the built-in non-answer phrases was treated as missing — so "Not enough
  housing" or "Unable to trust government" left the counts, the Data Quality
  tab and both the Excel and R exports. In one British Election Study file, 142
  of the 172 answers treated this way were real answers. On a free-text column,
  an answer is now a non-answer only when the whole answer is a stock phrase
  such as "N/A" or "Don't know"; other column types are unchanged. This applies
  to projects you have already imported. "Don’t know" typed with a curly
  apostrophe, as phones and word processors write it, is now recognised on
  every column. A free-text column made mostly of such answers is now
  recognised as free text when a file is imported: it used to be suggested as a
  list of categories, which would have treated those answers as missing
  again. (#1048, #1079)
- **A row with more values than the file has column headings is pointed out.**
  An answer containing a comma that was not wrapped in quotes pushes every later
  value in that row into the next column and drops the last one, and the import
  used to do this without a word. Both the dataset import and the append now
  list such rows by line and record before you import, and afterwards link to
  each one in the data grid so you can correct it. (#985)
- **Blank lines in a file are counted the same way before and after import.**
  The preview skipped blank lines while the import added an empty record for
  each, so a dataset could hold more records than the preview promised. A blank
  line is no longer a record — except between answers in a one-column file,
  where it is how a spreadsheet writes an empty answer. (#983)
- **Links to a record in the data grid now always highlight it.** Following a
  search result to a record on the page already showing moved nothing and marked
  nothing. (#1055)
- **A code set now keeps one value per passage however you apply it.** Choosing
  a value in the set's own control replaced the previous one, but applying a
  value any other way — a keyboard shortcut, a click in the code list, the
  right-click menu, *Add code*, or several passages at once — added it beside the
  old one. That passage then dropped out of the set's agreement figure without
  anything saying so. Every way of applying a value now replaces the old one,
  and undo puts the old value back with its rating. A code grouped with one of
  the set's values now counts as that value throughout: the set's control shows
  it chosen, choosing another value clears it, and the set's panel says it is
  there. Applying two values of one set together is refused with a message
  naming the set. (#1028)
- **Undo no longer changes another coder's work after you switch coder.** Steps
  made before a switch could be undone as the new coder, removing that coder's
  coding or doing nothing at all. Switching coder now clears the coding pages'
  undo history and says so. (#1042)
- **Undoing an apply on several passages leaves alone the passages that already
  had the code.** It used to remove the code from all of them, including coding
  made before. (#1057)
- **The code-set agreement table shows "% agreement" as a percentage** ("85%",
  not "0.85"), like the tables beside it. A value renamed or switched off
  anywhere in the app now updates in the set's control straight away, and
  pressing the value that is already chosen no longer clears it. (#1038)
- **Applying a code that has a rating scale from the right-click menu now opens
  its rating bar**, as a shortcut or a click already did. (#1058)
- 🔴 **Editing a code's rating scale no longer changes your coding.** With a
  passage selected, a click inside the rating-scale dialog also counted as a
  click on the code itself: one removed the code from the selected passage,
  and its rating with it, and the next put it back unrated, on every passage
  grouped with that one. A click on the empty edge of a code's Options menu
  removed the code the same way. Clicks inside these menus and dialogs now act
  only on what they are on. This is also why a new step seemed to arrive one
  save late: putting the code back reopened the rating bar with the scale from
  before the save. **If you have edited a rating scale while a passage was
  selected, check that passage's codes and ratings, and those of passages
  grouped with it.** (#1111)
- **A rating bar that is already open shows a scale change straight away** —
  a new step, a new name, or a removed scale (the bar closes). A rating given
  before the step changed that now falls between the scale's points is named
  ("rated 3, not a point on this scale") instead of looking unrated. (#1112)
- **Every anchor label shows under the rating bar**, each beneath its own point.
  Only the two ends were shown, so a label for a middle point was saved and
  never seen. A scale too fine for buttons lists its anchors under the number
  box as well. The rating-scale dialog now says when an anchor falls between
  the scale's points, and names an anchor row that will not be saved because it
  lacks a number or a label. (#1113)
- **A step that does not divide the range no longer offers a point past the
  maximum.** A 0–10 scale in steps of 4 offered 12, which could not be saved; it
  now offers 0, 4 and 8, and the dialog says that 10 cannot be chosen. (#1114)
- **Codings imported from a model no longer count as coded.** How much of a
  source is coded is meant to measure people's coding, and the project overview
  already worked that way — but the Text Coding progress bar and totals, the
  "N coded" figures in the column picker and on the analysis page, the coding
  bar on the conversation, document and observation pages, and *Jump to
  uncoded* all counted a model's labels too. A model that labelled a whole
  column made it read as fully coded. So did the "N coded" figure for a
  document on the analysis page's Content tab, the Timeline chart for
  observations, and the orange mark on conversation turns that no one has coded
  yet. They now count people only; the model's codes still show on each
  passage, attributed to it. The Timeline on the *Machine* layer now shows the
  model's marks alone, where it showed people's and the model's together. The
  "N codes" figure on a conversation's card counts the codes people used. With
  blind coding on, a turn only a colleague has coded now shows the orange mark
  too, so its absence no longer tells you someone coded it. (#1029, #1077)
- **The comparison between people and an imported model now has its own tab,
  *Model comparison*, and a researcher working alone can reach it.** It sat on
  the Reliability tab, which appears only once a project has two people coding —
  so on a one-person project with an imported model, the comparison was never
  shown. The tab appears when a model has coded the project. With blind coding
  on, it compares only your own coding with each model and says so. The
  *Machine* layer choice on the analysis page now appears only when a model has
  coded the project you are in, not whenever one exists anywhere on this
  computer. (#1030)
- **Bringing in a project file no longer puts a model's codings under a person
  with the same name, or merges two runs of a model.** Coders in a file were
  matched to coders here by name alone, so a model called "Model-1" landed on a
  person called "Model-1" — whose codings then counted in consensus and
  agreement — and two configurations of one model became one coder. A model now
  matches only a model run with the same configuration, and a person only a
  person; otherwise it is added under a numbered name that no other coder in the
  file uses, and the merge screen shows that name and says why. The merge
  screen also no longer says a new model coder turns on consensus and
  agreement, and it offers only coders of the right kind to map onto. (#1034,
  #1071)
- **"How it was reached" for a model can be set back to *Not recorded*.** Once a
  way of reaching the model had been picked there was no way back to "unknown",
  and the configuration cannot be changed after the model's codings arrive — so
  a mis-click became a permanent record. *Not recorded* is now an option. If the
  model name is left blank, the form now says that how it was reached, the
  settings and the prompt will not be recorded, instead of dropping them
  silently. (#1006)
- **Importing codings treats grouped passages as one unit, as coding does.**
  A code or rating imported for one passage of a group reached only that
  passage, so the group read as half coded. It now reaches every passage in the
  group, and the check says how many extra passages that adds. A file that gives
  one coder two different values of a code set, or two different ratings of a
  code, for the same passage or group now has neither row imported, with a
  sentence naming both lines — before, the later row won. A code grouped with one
  of a set's values now replaces the coder's other value on import, as it does
  everywhere else. (#1031)
- **The Coded Segments export can be imported back as it is.** Its ratings were
  dropped (the export calls the column "Rating"), a code whose name starts with
  "@" or "=" was not recognised, and codes such as "Unclear" were refused. All
  three now come through, so exporting a project's coding and importing it as
  another coder reproduces it exactly. (#1032)
- **Importing codings with your own id column works as intended.** The "ids in
  your file" list offered only open-text columns, from every dataset, so a
  `post_id` column could not be chosen. It now lists the columns of the dataset
  being coded that can hold an id, identifier columns first. A column from
  another dataset is refused, and so is coding a column that is not open text,
  whose codings no page would show. (#1032, #1061)
- **The check before importing codings counts ids and code names separately**,
  as "found 3 of 500", so a file built with the wrong ids no longer also reports
  that none of its codes matched. It now warns separately when none of the code
  names is in the project. (#1004)
- **A name in the file that matches an archived coder is shown as archived.**
  The coder list left archived coders out, so such a match showed as blank, and
  the codings went to a coder whose work is hidden and left out of agreement
  figures. The coder is now listed and labelled, with an option — on by
  default — to bring them back. Bringing a coder back (here, in Settings or when
  merging a project) now marks participant scores as needing a refresh, as
  archiving one already did. (#1031, #1063)
- **A new coder created during a coding import must be marked as a person or a
  model.** It defaulted to a person, and this cannot be changed afterwards — a
  model's labels imported with one missed click counted as a colleague's in
  agreement figures. A name whose rows all fail the check is now left out by
  default rather than created as an empty coder. When two names in the file are
  mapped to the same coder, the page says so, and a passage they disagree about
  imports neither. (#1038, #1064, #1039)
- **Model settings that contain commas are recorded whole.** A setting such as
  `stop=["END", "###"]` was cut at its first comma. Values in brackets or quotes
  now keep their commas. (#1038)
- **A coding file with thousands of problems no longer freezes the page.** Every
  row that could not be imported was listed at once — a 200,000-row file with
  the wrong ids took 33 seconds and 1.8 GB of memory to show. The page now shows
  the first 200 with a button to download the full list as a spreadsheet, and
  opens in under 4 seconds. The summary of problems is written in words. (#1065)
- **Importing a large file of codings that uses code sets is much faster.** At
  the 200,000-row limit, checking such a file took about 50 seconds, during
  which the app answered nothing else; the whole import now takes about 9
  seconds. (#1062)
- **Pages opened after a coding import show the imported codings straight
  away**, instead of up to a minute later. Renaming a model coder or recording
  its configuration now updates the Model comparison tab straight away too.
  (#1038)
- **Screen readers are told five more things the screen already showed.** A
  machine coder whose configuration can no longer change says so when its
  settings open, and its Edit button no longer promises a configuration change;
  the participant picker marks which participant a record is linked to (it was
  shown by colour alone); the Participants heading reads its count as
  "Participants (250)" rather than "Participants(250)"; the Participants page's
  *All* and *No linked sources* filters say which one is on (also shown by
  colour alone); and the tooltip on the merge's coder step counts people, not
  coders, toward agreement. (#1067, #1109)
- 🔴 **Correlations, comparisons and the Excel and R exports agree with the rest
  of the app about which answers are non-answers.** This release recognises
  more ways of writing a non-answer — "Don’t know" with a curly apostrophe,
  extra spaces, a trailing full stop — and every screen that reads answers as
  text followed at once. But the numbers stored when a survey was imported still
  counted those answers, so one column could give two different averages on two
  screens. The first time the app starts after this update, it clears the stored
  number for every such answer in a column that has no missing values of its
  own declared, re-scores any reversed scale that included one, and marks the
  results that used the column as needing a recompute. A project imported from
  a file saved by an earlier version is checked the same way as it arrives.
  (#1069)
- 🔴 **A saved chart or canvas in an imported or duplicated project shows that
  project's data.** A chart saved with a coder filter kept the original
  install's coder number, so after a colleague's project was imported a "Bob
  only" chart could show someone else's coding. Charts also kept the original
  project's numbers for observations, a comparison's grouping variables and the
  Content tab's chosen source, and a quantitative chart's custom order was read
  as codes. Worst, every chart placed on a canvas carries its own copy of its
  settings, and none of those were updated at all — a duplicated project's
  canvas asked for the original project's codes and sources. All of them now
  point at the imported project's own records. The correction is made as a
  project is imported or duplicated, so a project imported or duplicated before
  this version keeps the old references. (#1068)
- **A chart whose comparison or cross-tab variable was deleted now says so.**
  The warning that a saved chart refers to something deleted looked for its
  grouping variable under the wrong names, so it never fired for comparisons
  or cross-tabs. (#1086)
- **Undo on grouped turns gives each turn back exactly what it had.** Coding one
  turn of a group codes the whole group, but the turns in a group do not always
  hold the same codes. Undoing an apply could remove a code another turn in the
  group had before; undoing a removal could add the code to turns that never
  held it; and undoing a choice in a code set gave every turn the selected
  turn's old value. Each turn now gets back its own codes. Known limit: turns
  that were rated differently before they were grouped all get back the same
  rating, because a group is rated as one unit (#1087). (#1070)
- **With blind coding on, the "N coders" badge no longer names your
  colleagues.** Hovering the badge beside the blind-coding switch listed every
  coder on the source — which is exactly what blind coding hides — and screen
  readers read the list out. It now gives the number and says the names are
  hidden. (#1078)
- **Changing a variable's type now works out its numbers again.** A variable's
  numbers are worked out from its answers when they are stored, using the type
  it has at the time — and changing the type afterwards left them as they were.
  A column of numbers entered or imported as categories and then changed to
  *Numeric* kept no numbers at all, so averages, correlations, comparisons and
  both exports treated it as empty while the grid showed the values. Changing
  the type, or a variable's scale labels, now works out every value again and
  marks the charts and formulas that use it as needing a recompute. A variable
  whose type was changed before this version keeps its old numbers until its
  type is changed again. (#1079)
- **A chart saved on the *Machine* layer shows the model's coding wherever it
  appears.** On a canvas it was drawn from people's coding instead, and opening
  it again on the analysis page switched it back to the *Coders* layer, with
  nothing on screen to say either had happened. (#1098)

### Security

- **Updated the desktop app's built-in browser engine** (Electron 42.8.1 →
  42.11.8). The desktop app had fallen fifteen releases behind its Electron
  line. The releases in between fix four published Electron security issues and
  bring thirteen rounds of security fixes from Chromium, the engine inside
  Electron. Of the four Electron issues, only one could apply to how this app
  is built, and exploiting it would first need someone to run their own code
  inside the app window. Electron's notes for these releases also fix two
  things this app met. On Windows, pages were slower to draw and start-up was
  slower in every release from 1.3.1 on, which all shipped the Electron version
  that caused it. On Linux, the *Save recovery key* dialog opened in an
  unusable folder. (#1093)

## [1.5.4] - 2026-09-26

### Added

- **Import codings from a file — including labels a model produced elsewhere.**
  Until now the only way another person's coding could reach a project was a
  Mixed Measures project file. *Analysis → Import codings…* takes an ordinary
  CSV — one row per coding, `unit_id, coder, code`, optionally a rating — and
  applies it to passages you already have: transcript turns, document paragraphs,
  observation clips or open-text survey responses.

  Three things it will not do, each on purpose. It will **not guess whose coding
  it is**: every name in the file needs an explicit answer, because a name that
  looks like a colleague's is not evidence that it is theirs. It will **not guess
  what your ids mean**: you say whether they name segments or records, because
  those are different things and picking wrong would attach judgements to the
  wrong passages. And it will **not half-apply a file**: the whole thing is
  checked first, and anything that cannot be applied comes back with its line
  number and a sentence saying why — a record that does not exist, a code that
  was retired, a rating outside its scale, two rows that contradict each other.

  The coded-segments export gained a **Unit ID** column so a file exported from
  Mixed Measures can be read back into it.

- **Labels a model produced are their own layer, and the layer records which
  model: reached how, at what settings, under what prompt.** Codings imported
  from a model sit on the roster as a machine coder — attributed, filterable and
  permanently outside every agreement figure — and Mixed Measures keeps the
  model's identity with them.

  Recording which model is not a small matter. A 2026 review of published research using language
  models for qualitative coding found that three quarters of studies report no
  model settings at all, and nearly half do not say whether the model was reached
  by an API, a web interface or a local installation — while the reported
  agreement between those models and human coders ranges from 36% to 99%, largely
  because nobody can tell what was actually run. Mixed Measures records it: the
  model, how it was reached, its settings and its prompt, kept with the layer and
  exported with the project.

  Two configurations of one model are treated as **two coders**, so the
  configuration is fixed once a layer holds any coding; the coder's name can
  still be changed.

- **A model comparison on the Reliability tab.** One figure per person, per
  model, per code, with how many passages each side actually reached. It sits
  below the reliability tables and outside all of them, and it says in so many
  words what it is: a description of the model's behaviour, not inter-rater
  reliability, and not evidence that the coding is correct. Nothing in it enters
  the agreement figures above.

- **Code sets: a group of codes a passage takes exactly ONE of.** Some codes are
  tags — a passage either has them or it does not, and any number can apply. But
  a great deal of coding is really a *variable*: a stance is positive, negative,
  neutral or ambiguous, and exactly one of those is true of any given passage.
  Until now Mixed Measures could only treat those four as four independent tags,
  which meant the reliability tab reported four separate agreement figures plus a
  pooled number that no content-analysis textbook names — and never the one
  figure a methods reviewer actually asks for: *how much did the coders agree
  about stance?*

  A code set answers that. Create one from *Codebook → Sets*, add the codes that
  are its values, and every coding surface shows them as a single-choice control
  above the code list: choosing one value clears the one before it, and there is
  a clear button for "none of these". The Reliability tab gains a third table
  with one Krippendorff's α per set, a breakdown showing how each value
  performed, and — for each pair of coders — a grid of which value one chose
  against which the other chose, so a low figure tells you *which two categories
  are being confused* rather than only that something is wrong.

  Two things it states rather than assumes. You choose whether every passage
  must take one of the values: if it must, a passage nobody assigned is treated
  as missing data; if it need not, that blank is the real answer "none of
  these". The same coding produces different agreement figures under those two
  readings, so the table says which one it used. And where a coder has somehow
  ended up holding two values at once — which can happen when two people's work
  is merged, or when a set is created over coding that already exists — Mixed
  Measures says so and leaves that passage out of the figure, rather than
  picking one of the two on the coder's behalf. (queue row 48)

- **Restore from a backup Mixed Measures made, without finding the file first.**
  *Settings → Backup & Data → Backup history*, which already listed your
  backups, now lets you restore, download or delete each one, and names each by
  the exact time it was taken. Until now the only way to restore was to pick a
  `.mmbackup` file from your disk — and that had a 500 MB limit while making a
  backup had no limit at all, so a large project could reach a size where Mixed
  Measures wrote backups it would then refuse to read back. Restoring from this
  list is not held to that upload limit, because nothing is copied or uploaded. It also makes a
  recovery instruction possible to follow: when a restore fails partway, Mixed
  Measures saves your previous data and tells you to restore that backup — and
  now you can, from the same list. Restoring still previews what the backup
  contains and asks you to confirm, whichever way you reach it, and the
  confirmation now names the backup it is about to restore. The limit for a
  backup brought from another computer is stated on the screen instead of
  arriving as an error after the whole file has transferred. (#971)

- **A survey file too large to import is no longer a dead end.** A file over the
  import limit of 4,000,000 values was refused with advice to skip columns in the
  import wizard — which the file never reached, and which would not have changed
  the size reported anyway. The import now offers a step to choose the columns
  you need, and counts only those against the limit. When a file is still too
  large, the message says what works: remove columns or split the rows in the
  file before importing. (#973)

- **A project now says how close it is to the limit for sharing it.**
  Duplicating a project, exporting it and merging a colleague's coding are
  limited to 4,000,000 stored values across the whole project — a different limit
  from the one on a single import — so filling datasets could use it up with no
  sign until the wall. The Overview and the export dialog now show how much of it
  the project uses. (#974)

### Changed

- 🔴 **Project files (`.mmproject`) have a new layout, and older versions of
  Mixed Measures cannot open them.** A project file used to hold all of your
  data in one document that had to be read into memory in its entirety before
  anything could be imported — on a large survey that was nearly 3 GB of memory
  for a file of 24 MB on disk, and it was the single largest cost of importing,
  duplicating or merging a project. Each kind of record now has its own section
  inside the file, so Mixed Measures reads them a few thousand at a time instead,
  and the file itself is no larger. **Project files you already have still open
  normally** — nothing becomes
  unreadable, and backups (`.mmbackup`) are not affected at all. What changes is
  the other direction: **a project file saved by this version will not open in
  1.5.3 or earlier.** It is refused with a message saying so, rather than
  imported as a project that appears to have no data in it, so if you exchange
  project files with a colleague you both need this version. (#958)

- **Importing, duplicating or merging a project with a lot of coding is much
  faster and needs far less memory.** The project file no longer has to be read
  into memory whole, codings are now written in batches, and the agreed coding
  that Mixed Measures rebuilds after every import is worked out a passage at a
  time instead of all at once. Measured on a real survey project with 1.2 million
  codings, importing it took **561 seconds and 2,969 MB of memory in 1.5.3, and
  takes 99 seconds and 445 MB now**, and the agreed coding it rebuilds is
  identical. A large survey dataset with no coding also imports in a fraction of
  the memory it needed. (#958, #994)

- **After importing or duplicating a project, its saved results are marked out
  of date until you recompute them.** Project files no longer carry the
  per-record scores behind computed results, so the numbers you see come from
  this copy of Mixed Measures rather than from whatever the other copy last
  computed. The import says how many saved results need recomputing. (#958)

- **Checking a large project file before importing or merging it takes a moment
  rather than up to half a minute.** Mixed Measures read the whole file just to
  list its coders and codes — 12.5 and 15 seconds of reading on the two largest
  test projects, behind a *Validating…* button. Files saved by this version carry
  a short summary instead. Files from earlier versions are still checked the old
  way, and uploading a large file still takes as long as it takes. (#860, #962)

### Fixed

- 🔴 **A backup now always holds your latest saved work.** A backup copied the
  database file, and a change you make does not reach that file straight away.
  When a backup started while something else was using the database — an export,
  an import or a merge on a large project — it could quietly leave out the most
  recent work, and it still looked like a good backup: it opened, and it passed
  every check the restore preview makes. This applied to every kind of backup,
  including the ones taken automatically before a restore or a withdrawal, and to
  the copy Mixed Measures makes of your database before upgrading it. Backups now
  go through SQLite's own backup mechanism, which captures everything saved even
  while other work is running, without waiting for it and without slowing it
  down. On macOS and Linux the old copy could also, in rare cases, let another
  program that opened the database afterwards disrupt the running app; that is
  gone too. If another program holds the database locked, a backup is refused
  with a sentence saying so, rather than written incomplete. (#1025, #1044)

- **Removing a participant's data now stays on screen until it has finished,
  and can no longer report a failure that did not happen.** The confirmation
  closed the moment *Back up and remove* was pressed, so nothing said that a
  backup and a removal were under way — on a large project, up to a minute —
  and the person's row invited a second press. If it took longer than 30
  seconds, the screen also said the removal had failed and nothing had changed,
  while it went on to finish. The confirmation now stays open, shows how long it
  has been running, and closes when the removal is done. Downloading a backup
  and removing a participant also no longer freeze the rest of Mixed Measures
  while they work, and the *Backup now*, *Download Backup*, *Restore from a
  file* and *Restart to update* buttons keep keyboard focus while they wait.
  (#1025)

- **Restoring a backup no longer risks losing work done around it, and the
  screen now says what is happening.** A restore replaces the database file
  underneath the running app. Anything that reached the database while it ran —
  including Mixed Measures' own background tasks — could go on using the file
  being replaced, so a change made during or just after a restore could be
  silently lost. Mixed Measures now waits for work already under way to finish,
  then holds everything else off until the restore is done; anything that tries
  in the meantime is told a restore is in progress. The restore window used to
  close the moment Restore was pressed and show nothing until the app reloaded.
  It now stays open while the restore runs, and when it finishes says which
  backup holds the data you had before — the way back if you restored the wrong
  one — and waits for you to reload. A restore that fails keeps its explanation
  on screen. The preview also stops warning that "0 video recordings" were left
  out of a backup that had none to leave out. (#1024, #1037)

- **Restoring a backup made by an earlier version now brings it up to date, and
  one made by a newer version is refused before anything changes.** A backup's
  data is stored in the form of the version that made it. Restoring one from an
  earlier version used to install it as it was, and until Mixed Measures was
  closed and reopened any page that relied on something newer stopped working.
  This release changes that form, so every automatic backup taken before you
  upgrade is one of these. The backup's data is now upgraded as part of the
  restore — the preview says so beforehand, and the backup file itself is left
  as it was. A backup from a newer version used to be accepted with only a note
  that it came from a different version, after which Mixed Measures would not
  start at all; the preview now refuses it,
  names the version that made it, and nothing is changed. (#1026)

- **The colour and Options buttons beside each code in the Codes panel now work
  from the keyboard.** On the conversation, document and observation coding
  screens the panel took Enter and Space for itself whenever anything inside it
  had focus, so tabbing to a code's colour dot or its Options button and pressing
  Enter did nothing — changing a code's colour, adding a description or a memo,
  moving it to a category, giving it a rating scale or deactivating it all needed
  a mouse. The panel now leaves those keys to the control that has focus; moving
  through the code list with the arrow keys and applying a code with Enter work
  as before. (#1041)

- 🔴 **Importing a colleague's project no longer changes who your coding is
  attributed to.** A project file carried each coder's last switch time from the
  install it came from. When Mixed Measures next opened without a signed-in
  session (sessions last a day), it picked the coder most recently switched to
  — and that could be the colleague, so the app opened as them and everything
  coded from then on was attributed to them, with nothing but the name in the
  top bar to say so. Project files no longer carry that time, a file made by an
  earlier version is imported without it, and Mixed Measures now only trusts a
  switch made on this computer, which also puts right a project imported before
  this release. Check the coder name in the top bar if you imported a project
  from someone else since June. (#1027)

- 🔴 **Quotes could be shifted onto the wrong words when a project was imported,
  if the passage contained an emoji or certain other characters.** Mixed Measures
  carries a repair for project files written before version 1.3.1, which stored
  the position of a highlighted quote using a different counting rule. The repair
  was meant to run only on those older files — and because it was looking for the
  file's version in the wrong place inside the project file, it never found one
  and ran on **every** import instead. On a passage containing an emoji, a flag,
  a skin-tone modifier or a character outside the common range, an already-correct
  quote was moved one position earlier for each such character before it, silently,
  and again on each re-import. Only quotes on passages containing those characters
  were affected; ordinary text was never touched. The repair now takes the version
  from the file's manifest, where it is actually written. (#993)

- 🔴 **Agreement figures for coded survey responses no longer count answers your
  project treats as empty.** The Text Coding view leaves out answers your
  project is set to treat as empty, but the reliability figures counted them
  anyway, as passages every coder agreed to leave uncoded. That made coders look
  more in agreement than they were and every code look rarer, and it moved the
  per-code figures more than the overall one: on one test project the overall α
  barely changed while one code's α went from just above zero to below it. The
  passage count in the reliability table now matches what the Text Coding view
  shows. (#987)

- **Creating or refreshing the participant table no longer takes hours on a
  large coded survey, or freezes Mixed Measures while it runs.** Working out
  whose response each coded answer was looked through the whole project again
  for every few thousand answers; on a survey with 843,000 coded answers one
  refresh would have taken about six and a half hours, during which the app
  answered nothing else. It now takes about 20 seconds, and the rest of the app
  stays responsive while it works. The delay grew with both the size of the
  survey and the amount of coding in it. (#1021, #1022)

- **A backup that was never finished writing is no longer listed as one.** If
  Mixed Measures was interrupted while saving a backup — the computer shut down,
  the disk filled — it could leave behind an incomplete file that the app then
  counted as a backup, included in the total disk space it reported, and, if it
  was the most recent, used to tell you your data had just been backed up. One
  such file, 88 MB and unreadable, was found on a development machine. Backups
  are now written under a temporary name and only take a backup's name once they
  are complete, the same way the copies taken before a merge already were. Two
  backups made in the same second also no longer overwrite one another, and
  *Before a restore* and *Before a withdrawal* backups are now told apart in the
  list instead of both reading as "pre". (#981)

- **Closing Mixed Measures no longer uses up one of your automatic backups.**
  The snapshot taken when the app closes shared the same "keep the most recent
  five" rule as the 4-hourly automatic ones, so closing and reopening five times
  — an ordinary morning — replaced every automatic backup with five copies of the
  same moment, and the ability to go back to yesterday was gone. **Nothing in
  your projects was ever lost or changed by this**: what was shortened was how
  far back the safety net reached. Snapshots taken on closing are now kept
  separately, so the automatic ones cover the working day as they were meant
  to. (#920)

- **The backup folder no longer grows without limit.** Downloading a backup left
  a second full copy of it on the computer — including video, which downloads
  include by default — and nothing ever removed it; the two most recent are kept
  now, and the rest of the folder is listed under *Backup history* where any of
  them can be deleted. Separately, Mixed Measures saves a copy of your database
  before it upgrades it, keeping the five most recent **of each database** — so
  any database you have stopped using left up to five full copies behind forever.
  Copies belonging to a database that is no longer there are now cleaned up when
  the app starts; copies of a database you still have are never touched. (#982)

- **The list of safety copies no longer slows the Settings page down.** The
  copies saved before a merge or an overwrite were all drawn at once — on a
  machine with 1,954 of them that was nearly 3,900 buttons inside one small
  scrolling box, and every visit to Settings read all 1,954 files to build it.
  The 50 most recent are shown, with a *Show all* for the rest, and the count and
  total size above the list still describe every copy you have. (#978)

- **Adding rows to a large dataset no longer takes as long as importing it, and
  the preview's count now matches what is added.** *Append from file…* checked
  the new rows for duplicates by reading every record already in the dataset —
  twice, once for the preview and again for the import. Adding five responses
  to a 40,000-row dataset took 23 seconds to preview and 28 to import, and
  needed up to 2.6 GB of memory; it now takes about 3 seconds at each step and
  under 100 MB. The two steps also checked separately, and did not always
  agree. A response that appeared twice in the file was counted once by the
  preview and skipped by the import, so the page promised one more new record
  than it added. And a file giving number codes for a labelled question — a "6"
  where the dataset stores "High" — was matched against existing responses by
  the import but not by the preview. Both steps now use the same check, and the
  preview counts repeats within the file separately from responses already in
  the dataset. (#1014)

- **The import pages say what they take before you choose a file, refuse a
  wrong one straight away, and keep your place from the keyboard.** Every import
  page accepted a file over the 50 MB limit, gave an estimate of how long it
  would take to read — a 1 GB survey file was told 3,136 seconds — and refused
  it only after *Next* was pressed. A file over the limit is now refused the
  moment it is chosen, by name and size, and each page states the limit before
  anything is chosen. The limit is per file, and recordings keep their own 4 GB
  limit.

  A file of the wrong kind got four different responses. The dataset,
  transcript and document pages dropped it without a word, and the page for
  appending to a dataset sent it off and then blamed the file's text encoding.
  Every import page now says the file is not the kind it takes and names the
  formats it does. Merging a colleague's project checks the file type and its
  500 MB limit when the file is chosen, and choosing the same file again after
  an error now works — before, nothing happened.

  On the dataset, transcript, document and append pages, pressing *Next* or
  *Back* sent keyboard focus back to the top of the page; it now moves to a
  heading naming the new step. The observation and merge pages no longer move
  focus when you arrive, so *Skip to main content* is the first stop again. A
  finished dataset import is now announced to screen readers — after a long
  one, the last thing they had said was "Still working". (#1007, #1011, #1012)

- **The Conversations, Documents, Datasets and Observations lists now work the
  same way, and their sort order can finally be reversed.** Choosing the sort
  you already had was meant to reverse it, but the menu ignores a choice that
  has not changed, so oldest first, Z to A and least coded could never be
  reached. Each option now names its direction: *Newest first*, *Oldest first*,
  *Name A–Z* and *Name Z–A*, plus *Most coded* and *Least coded* on
  Conversations and Documents and *Most covered* and *Least covered* on
  Observations. The Datasets and Observations lists now have the same search
  and sort as the other two, and the Observations list takes a dropped file.
  The Datasets list said it imported CSV files only; it now names Excel and
  SPSS files too. A file dropped on the Documents list that belongs somewhere
  else — a transcript or a recording — is sent to the right import page, as the
  Conversations list already did, instead of being ignored. The search box now
  says it searches by name, and in a narrow window the Import button no longer
  sits past the edge of the screen. (#1008)

- **Merging a colleague's project now says what it is doing while you wait.**
  The merge showed only "Merging…" until it finished, however long that took.
  It now says that a safety copy of your project is saved first and then the
  codings are added, how long it has been running and how long a file of that
  size usually takes, and says plainly when it is taking longer than usual.
  Screen readers hear it when the merge starts and every 30 seconds after.
  (#1015)

- **Text on coloured buttons is easier to read, in light and dark mode.** White
  text on the green and orange Import buttons fell short of the accessibility
  guideline for readable text — a contrast of 4.5 to 1 — at 3.05 and 2.60, and
  in dark mode every standard button and every tooltip was white on bright
  green, at 2.92. Blue and purple had the same problem: selected filter
  checkboxes, the selected point on a rating scale, the codebook's Save button,
  several canvas buttons and toggles. So did uncoded clips on the observation
  timeline. Light mode now uses deeper shades with white text, and dark mode
  keeps the bright colours with near-black text; the new pairs measure at least
  5.4 to 1. The Observations Import button uses the Observations teal instead
  of borrowing green. (#1009, #1016)

- **Appending rows from a file now respects the dataset's size limit.** Adding
  one record by hand was checked against the 4,000,000-value limit, but
  appending a whole file was not. Both the preview and the import now check
  first — before reading the records already there — and say how many more
  records the dataset has room for. (#972)

- **A merge refused because the project is too large no longer says it was an
  overwrite.** It read *"Overwriting was stopped because the project being
  replaced is too large to snapshot first…"* — on a merge, which adds to a
  project and replaces nothing — so it read as though the project might have
  been replaced. It now describes the merge. (#977)

- **In a narrow window, the Codes panel on the coding screens stays on screen.**
  At a small window size — a 1280×720 window at 200% zoom — the conversation
  coding screen pushed its Codes panel past the right edge with nothing to
  scroll to, and the document and observation screens squeezed theirs to a
  sliver. It now stays on screen, with the code list scrollable. (#998)

## [1.5.3] - 2026-09-19

### Added

- **See, download and delete the copies taken before a merge or an overwrite.**
  Merging a colleague's coding into a project, or replacing a project from an
  imported file, has always saved a full copy of the project first. Those copies
  were never listed anywhere and never cleaned up, and the advice to "import that
  file" pointed at a folder the app does not show. *Settings → Backup & Data* now
  lists them: which project each one is of, whether it came before a merge or an
  overwrite, when it was taken and how much space it takes, with the total shown
  before you open the list. Download a copy to bring it back with Import Project,
  or delete the ones you no longer need. Nothing deletes them for you, and the
  confirmation warns you when a copy belongs to a project that is no longer in
  Mixed Measures, because it may be the only copy of it. A copy is also now
  written in full before it appears under its name, so a full disk can no longer
  leave a broken file that looks like a good one, and two copies of the same
  project taken within one second no longer overwrite each other. (#919)

- **The data grid can be worked from the keyboard.** In a dataset's Data view
  the cells are now reachable by Tab and navigable with the arrow keys, with
  Home and End for the ends of a row and Ctrl+Home / Ctrl+End for the ends of
  the table. Pressing F2 or Enter opens the editor on the cell you are on, and
  Escape puts you back on that cell rather than dropping you out of the grid.
  Until now the only way to select a cell was to click it, so a keyboard user
  could not reach one to edit at all: the editing shortcuts added in the last
  release worked only after a mouse had started the job. The grid takes a single
  Tab stop however many cells it holds, in the usual spreadsheet way. (#946)

- **Rate coded passages in a second pass.** *Analysis → Ratings* walks through
  the passages you have coded with a code that carries a rating scale but have
  not yet rated, one at a time, with that code's scale and its anchor labels on
  screen. Type the number, or arrow to it and press Enter; **Esc** leaves the
  passage unrated and moves on. It covers everything you can code — interview
  turns, document paragraphs, observation clips and survey responses — and you
  can work through one code at a time, which is what makes a run of ratings
  comparable: the same instrument, the same anchors, many passages in a row.
  It shows only your own coding and never a colleague's rating, because seeing
  someone else's judgement before giving yours is exactly what makes an
  agreement figure meaningless. A count per code tells you where the thin
  coverage is. Until now a rating could only be given at the moment of coding,
  or one at a time from the coding screens, so a scale declared after the
  coding was done left every earlier passage unrated with no practical way to
  catch up. (Roadmap row 45)

### Fixed

- **Two codes can no longer be given the same name.** Mixed Measures accepted a
  second code named exactly like one you already had, and once created the two
  were impossible to tell apart on a coded passage — every count, co-occurrence
  and agreement figure was then split between them, silently. Three of the ways
  into creating a code never checked at all: the Create Code panel and dialog on
  the Codebook page, and the quick *New Code* box the coding screens open. They
  check now, naming the code you already have before you press Create, and
  Mixed Measures itself refuses a duplicate whichever route you came by — so
  renaming one code to another's name is refused too, which it was not. Names
  are compared ignoring capitals and surrounding spaces, and a code you have
  deactivated still holds its name: reactivating it later beside a twin is the
  situation this prevents. Importing a codebook is unaffected — an imported code
  is still identified by its name *and* its place in the category tree, so two
  codes that legitimately share a name under different categories still import.
  (#963)

- **Screens no longer tell you your work does not exist while they are still
  loading it — or after the loading failed.** A list that had not arrived yet
  looked exactly like a list with nothing in it, so a dozen screens said *"No
  clips yet"*, *"No conversations yet"*, *"No reliability tests yet"*, *"Create
  your first canvas"*, *"No participants found"* or *"No response values found"*
  about work that was there — briefly on a fast project, and permanently when
  the request failed. Each of those screens now says that it is loading, or that
  the loading failed and nothing in your project has changed, with a Retry.
  Where a request fails, pressing Retry and succeeding puts you back in the page
  rather than at the top of it.

  The same mistake also switched off checks that only run in the app, so while a
  list was unanswered you could: type a rule's response values and have them
  silently replaced the moment the rule list arrived; save a recode rule that
  maps nothing; add a second category, or a second reliability test, of one that
  already existed; import a dataset or a conversation under a name already in
  use; and not be told that a speaker or an imported ID matches someone already
  in your project. The observation workbench also invited you to mark your first
  clip on a recording that already had six, and offered *Freeze segmentation*
  with the words "there are no clips to freeze yet" beside six clips.

  Two deliberate choices, because they are visible: an import whose duplicate-name
  check *failed* still lets you import, with a line saying the name was not
  checked — an import you cannot finish loses more than a name you can change;
  and a rating-scale test you have already saved is now only offered for creation
  once the app knows what you have saved.

  The same round covered the screens that showed a wrong *number* rather than a
  wrong sentence. A conversation's coding progress read *"0 of 10 participant
  segments coded — 0%"* beside a transcript saying *"No segments found"* while
  the transcript was still arriving, and said both permanently if it failed to
  arrive, which reads as the transcript having been lost. The Sources list in
  Qualitative Analysis said *"No sources available"* while three of its four
  lists were still loading; the timeline chart told you to pick an observation
  under Sources when you may already have picked one; the canvas Materials panel
  counted your excerpts, charts and memos as zero; the Notes and Memos panels did
  the same, and announced *"0 notes found"* for a search still running; the
  dataset tab strip read *"Variables 0"*; the picker for linking a participant to
  a dataset record said *"No rows found"*; and the Codebook's filter panel said
  there were no sources to hide. Each of these now shows nothing rather than a
  nought until it knows, and says so when a load fails.

  Two smaller things fixed alongside: a conversation's coding progress was being
  announced twice by screen readers, because the bar and the number around it had
  each been given the same name at different times; and the canvas Materials
  panel, when closed, still held five controls that could be reached with the Tab
  key even though the panel was not on screen. Closing it now returns you to the
  Materials button.

  The last of this round covered the screens that waited properly for a list and
  then said the wrong thing when the request *failed*. A co-occurrence chart
  placed in a written canvas read *"No coded units found with current filters"* —
  as a finding, beside two charts on the same page that had drawn — and a
  timeline in a canvas said the observations it was built from were *no longer in
  this project* — asserting a deletion that had not happened. The
  timeline on the analysis screen printed each recording's name and real length
  beside *"No clips in this observation yet."* The analysis sidebar said *"No
  variables found"* on a project with four datasets and a hundred variables, and
  said it permanently. A search that failed read as *"No results for …"*, which
  says your own material does not contain what you searched for. The quote board
  invited you to start curating quotes; the picker for "who is this document
  about?" told you to go and add participants you already have; the cross-tab
  told you to select a variable you had just selected; and the value-label editor
  opened with no responses to label and nothing saying why. Each now says the
  load failed, that nothing in your project has changed, and offers a Retry.

  Two judgements worth stating. Setting up a merge of a colleague's coding now
  *stops* if your own codebook cannot be loaded, rather than carrying on — with
  it missing, every code of theirs could only be brought in as a new one, which
  would have quietly doubled your codebook. And a chart inside a canvas says it
  is unavailable without offering a Retry, because a canvas redraws its charts
  when you open it again and a button on every figure would be noise. (#963)

- **Three "All …" buttons announced their count with no gap.** The buttons at
  the top of the Conversations, Documents and Datasets lists read out as
  *"All Datasets1"* rather than *"All Datasets 1"* to a screen reader. This was
  reported fixed in 1.5.1 and was not: the change made then looked right in the
  page's text and made no difference to what is announced. Measured and fixed
  properly this time, on those three buttons and on the new Ratings screen.
  (#954)

- **Reliability no longer says it is "unavailable" when it is only slow.** On a
  large coded project the pooled reliability table can take close to a minute to
  compute, and the app gave up waiting after 30 seconds and then told you
  *"Reliability is unavailable for this project"* — a statement about your data
  that was not true. It now waits as long as an export does, says *"Computing
  reliability…"* and then that a large project can take a minute or more, and if
  the calculation genuinely fails it says so and offers to try again. A request
  that ran out of time is no longer quietly sent a second time, which had made
  the server do the whole calculation twice. (#957)

- **Large text selections no longer fail.** Selecting many open-ended questions
  at once — on a large survey, roughly nine waves or four big questions — made
  several things fail with an error: the coding progress count in Text Coding,
  exporting the coded texts, Cross-Analysis (code frequencies, cross-tabulation,
  code density, response length and its export), and merging two heavily used
  codes on a project with more than one coder. All of these now work at that
  scale, and the progress count, the export and Cross-Analysis no longer hold up
  the rest of the app while they run. When the
  progress count cannot be shown, Text Coding now says *"Progress unavailable"*
  instead of silently removing the whole status area, and the *Colleagues hidden*
  switch and coder count stay on screen. (#956)

- **Screens no longer say your work is missing while it is still loading.** On a
  large project, several screens briefly told you there was nothing there:
  Text Coding said *"No text columns found in this project"*, Qualitative
  Analysis said *"No segments or text has been coded yet"* and showed a count of
  0 beside every code, and the codebook panel opened on *"No codes yet. Add your
  first code below."* — for as long as the data took to arrive, which can be
  several seconds. If the data failed to arrive at all, they kept saying it. Each
  of these now says the data is loading (and, after a while, that a large project
  can take a minute or more), or that it could not be loaded, with a Retry button
  and a reminder that nothing in your project has changed. The code panels no
  longer let you add a code before the code list has arrived: until then they
  could not tell that a code with that name already existed, and would create a
  second one. The codebook panel now also refuses a name that is already in use,
  as the other code panels always have. (#961)

- **Blind coding no longer shows colleagues' coding while the coder list is
  loading.** Blind coding hides your colleagues' codes until you choose to
  reveal them, so that your own judgement is independent. It depends on knowing
  who the other coders are, and until that list arrived the app treated you as
  the only coder: blind mode was off, and colleagues' codes appeared on the
  coding screens and in the analysis counts. The most likely way to meet this
  was opening a project you had just imported from a colleague: the import adds
  their coders, but the app kept using the list of coders from before the
  import, so their coding stayed visible for as long as you stayed on that page.
  Now, until the coder list is known, every coding screen shows only your own
  coding, the analysis and progress counts wait for it rather than counting
  everyone, and importing or merging a project refreshes the list straight away.
  Separately, if you revealed colleagues, chose to view archived coders, and then
  hid colleagues again, archived colleagues' codes stayed visible; they are now
  hidden again along with everyone else's. (#964)

- **Closing a dialog no longer sends keyboard users back to the top of the
  page.** After any dialog closed — Export, a delete confirmation, "Reveal
  colleagues' coding", Add variable and the rest — keyboard focus went nowhere,
  so the next press of Tab started again from the very top. Focus now returns to
  the control you opened the dialog from, including a card whose menu you used.
  If that control is gone — a card you just deleted, or Freeze, which turns into
  Unfreeze — focus moves to whatever took its place, such as the next card in the
  list. A delete's confirm button also keeps focus while the delete is running,
  instead of losing it the moment you press it. (#959)


## [1.5.2] - 2026-09-11

### Added

- **A document can now say who it is about.** Right-click a document in the
  Documents list and choose *Set subject…* to link it to a participant — a
  person, an organisation, a department, whatever the project's cases are. Once
  linked, coding on that document can be compared by the subject's attributes,
  exactly as conversations and survey responses already could; a document's
  coding was previously invisible to those comparisons because a document has
  no speaker to reach a participant through. The card shows who it is about,
  the participant's own page lists the documents about them, and one
  participant can have any number of documents (successive annual reports, an
  interview plus the artefacts filed with it). Documents can be unlinked again
  at any time. (Roadmap row 46)

- **Withdrawal reports now include documents.** A participant's withdrawal
  report counts the documents about them alongside their conversations and
  survey responses. When a withdrawal is carried out, those documents are
  **unlinked and listed for review** rather than deleted or blanked — a
  document that is *about* someone may be their own work or may simply name
  them, and only a person can tell which, so the tool removes the identifying
  link and hands the list back.

- **A participant table: rating scores become variables.** The Datasets page
  offers *Add participant table* — a table the tool keeps in step with the
  project's participants, one record per participant, keyed by their
  identifier. For every code that declares a rating scale it maintains two
  columns: *{code} (score)*, the mean of that person's per-passage ratings, and
  *{code} (rated passages)*, how many passages that mean rests on — kept as a
  variable of its own so that a score over eight passages and one over a single
  passage are never the same evidence. Each passage's rating is the median of
  the coders who rated it: a single-coder project scores from that coder's
  judgement, and a multi-coder one from the passages the team agreed carry the
  code. Because the scores are ordinary columns, the analysis pickers, group
  comparisons, charts, the crosswalk and the R export pick them up with no
  further step. The table is a snapshot: it states when it was computed, an
  amber marker warns when something it depends on has changed since, and
  *Refresh* recomputes every score and reports what it could not score and why
  — a rating on a video clip, a facilitator's own turn, a speaker or document
  not yet linked to a participant, a code the coders did not agree applies.
  The rows belong to the tool (they cannot be deleted, appended to from a
  file or re-linked), the columns are yours: add variables, edit the cells in
  them, rename, export. (Roadmap row 45)

- **A table you can build by hand.** *Blank table* on the Datasets page creates
  a dataset with no file behind it, and *Add ▾ → Add record* on either tab of a
  dataset adds one empty record; the variable menu adds the columns. The case
  it serves is the small lookup table that exists nowhere as a file — ten
  departments and three columns — which until now had to be built in a
  spreadsheet and imported. A hand-authored table is an ordinary dataset with
  every affordance. A new record takes the next identifier after the highest
  one in the table, and lands after imported rows rather than ahead of them;
  an empty table shows its headers and says what it still lacks instead of a
  blank page. (Roadmap row 47)

### Changed

- **The Excel export's "Summaries" sheet is now "Sources", without the empty
  Summary column.** That column could never hold anything: the panel that wrote
  summaries was removed from both workbenches months before the first release,
  and no version you could have installed was able to fill it in. An always
  blank column in an exported workbook reads as data you forgot to enter. The
  sheet keeps everything else it listed, one row per conversation and document
  with its type, name, subject, date and status, and is named for that. The
  summary field is also gone from the API and no longer searched. Nothing is
  deleted from your projects: the underlying storage is untouched, so a summary
  feature could return without any conversion. (#895)

### Fixed

- **Setting a document's subject no longer moves the card or loses your place.**
  Choosing who a document is about sent its card to the top of the list and left
  the keyboard at the top of the page, which is awkward on a job you do to
  several documents in a row. The cause was an ordering one: documents imported
  together share a creation time to the second, and the list fell back to the
  order the server happened to send, which changes whenever a document is
  touched. The list now has a settled order that does not move, and focus
  returns to the card you opened the menu on. The Conversations list gets the
  same settled order. (#932)

- **The merge wizard tells you which step you are on.** Moving between steps kept
  the previous step's scroll position, so the Review step could open with its
  heading behind the toolbar, and the keyboard was dropped back to the top of the
  page each time. Each step now announces itself and takes focus when it opens.
  The review table's legend also explains the dash, which is what every row shows
  when the two codebooks already agree — it means the file brings nothing new for
  that code. (#935, #945)

- **A brand-new table's two buttons are no longer cut off at high zoom.** At the
  size a 1280 by 720 window has at 200% zoom, the *Add variable* and *Add record*
  buttons on an empty table were partly behind the status bar with nothing able
  to scroll to them. The panel scrolls within its own area now. The status bar on
  that screen also stopped telling you to click a column header or a cell, on a
  table that has neither. (#930)

- **The participant table no longer shows two columns headed "Participant".**
  One was the grid's own column showing each person's name, the other the
  tool's column showing the identifier they are matched by. The second is
  headed *Participant ID* now, so each says which it is. Tables made before
  this are corrected the next time they refresh, unless you renamed the column
  yourself, in which case your name is kept. (#928)

- **A participant score column reads the same way all the way down.** Scores
  were shown at their shortest, so one column ran `3.643 / 1.25 / 4.167 / 2`
  with nothing lining up and a whole number looking like a different kind of
  value. Scores now carry a fixed three decimal places and the count of rated
  passages beside them stays a whole number. The stored figures are unchanged.
  (#942)

- **The Data view calls a row a record, everywhere.** Deleting one asked
  *"Delete response?"* and promised to remove *"all their answers"*, which is
  wrong for a table of departments or sites. The confirm, the message afterwards
  and the Code Text tooltip all use the word the rest of the surface uses. The
  *Add Variable* dialog follows too: its fields were labelled *Column label* and
  *Column code* and its button said *Add Column*. (#940)

- **A new variable no longer defaults to a rating scale on a table that has no
  survey in it.** Adding the first variable to a hand-made table offered
  Ordinal, with *Strongly Disagree … Strongly Agree* suggested underneath, on
  exactly the reference tables the blank-table dialog describes as sites,
  cohorts or departments. The default follows the table now: Categorical where
  nothing was imported, Ordinal where a file was. (#941)

- **The record counter no longer reads "1 records".** The caption below it had
  been correct since an earlier fix; the toolbar had not. (#939)

- **An imported project no longer forgets which code each rating score belongs
  to.** A participant table keeps a hidden note on every score column saying
  which code it scores. That note was not translated when a project was imported
  or shared, so the columns arrived pointing at codes from the original copy. In
  the ordinary case the next refresh quietly rebuilt them, taking any chart built
  on them with it; on a colleague's machine, where the numbering can overlap, a
  column could have been filled with a different code's scores while keeping the
  first code's name. The note is translated on the way in now. A score column
  whose code did not travel with the file is left out altogether rather than
  imported as something nothing can repair, and the next refresh rebuilds it from
  the codes the project actually has. The same gap is fixed for charts that break
  a variable group into its individual variables. (#922, #948)

- **Deleting a code no longer leaves a broken chart behind.** When a code is
  deleted, the participant table drops the score columns that measured it —
  there is nothing left to compute them from. Anything you had built on those
  columns, a chart or a saved test, stayed behind pointing at a variable that no
  longer existed and failed with an error the next time it was opened. Those are
  now removed with the column, and the refresh tells you how many went, so a
  chart disappearing is something you are told about rather than something you
  discover. (#923)

- **A dataset or a variable can no longer be saved with a blank name.** Typing
  only spaces into a name was accepted and stored, leaving an unnamed table in
  your dataset list or an unnamed variable in every picker and export. Names are
  trimmed and a name that is only spaces is refused, on every path that sets one:
  creating a table, renaming one, importing a file, and adding or renaming a
  variable. The dialogs already prevented this; the gap was reachable by anything
  driving the tool directly. (#925)

- **A withdrawal report no longer counts a participant's own scores as answers
  they gave.** The participant table holds one record per person, so it appeared
  in the report beside their real surveys and its cells were counted as
  responses — telling you someone had answered three questions when they had
  answered none. Only cells in columns you added are counted now, and the row
  says how many values the tool maintains instead of leaving an unexplained
  empty count. The record is still reported and still removed on a withdrawal:
  under-reporting is the failure that matters here. (#896)

- **A data grid column header no longer reads its own name three times.** A
  screen reader announced the reorder handle's label, then the variable's name
  twice, then its type and, on a participant table, the whole sentence explaining
  how its score is calculated — for every cell in that column. The header now
  announces the variable, and the explanation stays available as a description.
  (#915)

- **Merging a colleague's copy no longer fails when you both have a participant
  table.** The table is the tool's own, so when two people each created one in
  their copy the merge treated them as two different tables and stopped with an
  error that named nothing and offered no way forward. They are now recognised
  as the same table: the rows are matched by person, and any variable your
  colleague added to their copy comes across with its values. Nothing was ever
  lost when this happened, the merge simply could not complete. (#921)

- **The participant table's own score columns can no longer be retyped or given
  rules.** Those columns are maintained by the tool, one for each code's score
  and one for the number of passages behind it. It was possible to change their
  type, declare value labels, declare missing values or attach a recode rule to
  them — and a type change survived a refresh, which quietly removed the score
  from every picker, comparison, chart and the R export while the tool carried on
  writing numbers into it. All four are refused now, and the controls say why
  rather than failing when you use them. Renaming the columns is still yours to
  do. (#926)

- **Text you typed into a table can be edited again.** In a table you author by
  hand, clicking an open-text cell that already had something in it opened a
  read-only viewer whose only button was Close, so a typo could be corrected only
  by deleting the whole record. Clicking now opens the editor, as it does for
  every other kind of value; the viewer stays for cells that come from an
  imported file and cannot be edited. Pressing Enter or F2 on a selected cell
  opens the editor too, which is what the rest of the app has always promised.
  (#927)

- **The variable editor is reachable at high zoom and from the keyboard.** At the
  size a 1280 by 720 window has at 200% zoom, the editor that opens from a column
  header ran off the bottom of the screen with its *Delete variable* item below
  the fold and nothing able to scroll to it. It also could not be opened without
  a mouse at all. The panel now fits and scrolls, the header carries a real
  button you can Tab to and open with Enter, and closing it returns you to that
  button. Each one names its own variable rather than saying "column options"
  eleven times. The *Unlink* control on a linked participant row had the same
  problem and now appears when it has keyboard focus. (#929, #931)

- **The Memos list's group headers are one control, not two overlapping ones.** A
  group header was a button with another button inside it: clicking the row
  collapsed the group and clicking the label inside it did something else, with
  only a hover underline to tell them apart. The row is now the collapse control
  and filtering to one entity is its own button beside it. On the Memos slide-out
  those inner controls did nothing at all when activated, which is why they are
  gone from there entirely. (#933)

- **Archiving a memo or a note no longer looks like deleting it.** The archive
  button carried the same trash icon as the permanent delete beside it and opened
  a red confirm, while the confirm's own words said the memo could be restored.
  It now has an archive icon and an ordinary confirm, and the red treatment is
  kept for the one control that earns it. The same correction was applied on all
  three places these controls appear, and the notes version, which had never been
  swept, also gained a proper name for screen readers. (#934)

- **Dark mode now covers the parts of the window the browser draws.** Scrollbars,
  drop-down popups and date, colour and number controls stayed in their light
  appearance, so a scrollbar rendered as a bright band across a near-black panel.
  Light mode is unchanged. (#936)

- **At high zoom the breadcrumb no longer covers the toolbar buttons.** On any
  project page with a three-level breadcrumb, the last part of the trail was
  drawn on top of the Search and Participants buttons, leaving all three
  unreadable. The trail now shortens with an ellipsis as it was meant to, and the
  separators between its parts hold their place. (#937)

- **Messages are readable in dark mode.** Every confirmation and error message
  appeared as a white card over the dark interface. They now follow the theme you
  chose in the app rather than the one your operating system is set to. (#938)

- **Creating a memo tells you it saved, and shows it to you.** Memos are grouped
  by what they are about and groups start collapsed, so a memo you had just
  written disappeared into a closed row with no message. Creating one now
  confirms it and opens the group it landed in. The "no memos yet" line also
  stops appearing underneath the form you are typing in. (#944)

- **Opening the app no longer overwrites your migration recovery points.**
  Before a database upgrade the app copies your whole database, so that a
  failed upgrade can be undone. That copy was in fact being made every time
  the app started, whether an upgrade was due or not, and only the five most
  recent are kept. So five ordinary launches after a bad upgrade would discard
  the one copy taken before it, which is the situation the copy exists for. It
  is now made only when an upgrade is actually pending. Startup is quicker and
  quieter as a result, and on a large project noticeably so. (#920)

- **The safety copy taken before a merge or an overwrite is now findable.**
  Replacing a project with an imported file, or merging a colleague's coding
  into one, has always saved a full copy of your project first. Nothing ever
  told you what that copy was called: it is a project file rather than a
  backup archive, so it does not appear in the Settings backup list, and the
  only way to find it was to guess. The merge summary and the overwrite
  confirmation now name the file and say how to go back to it, and the name is
  recorded in the project's activity log, which is where you will be looking if
  you need it days later. A merge's copy is also named for a merge now, rather
  than describing itself as preceding an overwrite that never happened.

- **A long coder name wrapped onto two lines in the top bar, and narrow
  windows scrolled sideways.** The name beside the colour dot is meant to
  shorten with an ellipsis when it does not fit; instead it wrapped, which grew
  the button taller than the bar that holds it. Separately, at around 640 pixels
  wide the name was shown when there was no room for it, so the whole page could
  be scrolled a few pixels sideways. The name now appears only when the bar has
  room to hold it at full width, which it decides from its own width rather than
  the window's, so a scrollbar no longer tips it over. Below that width the name
  is hidden from view but still announced to screen readers, as before. (#899)

- **A record added after a variable existed could not be typed into.** In
  three situations a row had no cell for a variable created before it — a
  participant added to the participant table after a variable was added by
  hand, a file appended to a dataset that has a hand-added variable the file
  lacks, and rows arriving through a project merge — and the grid discarded
  every edit to that cell with no message and no request. Every row now gets
  its cells, and rows already in that state are repaired the next time the
  dataset gains a row. (#897)

- **Renaming or describing a dataset left no trace in the activity record.**
  The entry was written after the change was saved and then discarded, so the
  audit log a project export can include, and the last-activity time on the
  project card, never saw a dataset rename. They do now. (#898)

- **Seven font-size pickers under Chart Options had no name.** The *Label*,
  *Ticks*, *Data* and *Title* size pickers on the Quantitative chart options,
  and the three on the Qualitative ones, announced only their current size to
  a screen reader. Each carries its caption now. (#900)

- **Four selects on the analysis sidebar were named only by the caption above
  them.** *Compare By*, *Secondary Grouping*, *Color Palette* and *Matrix
  Colors* under Relationships & Comparisons announced no name. They do now.
  (#901)

- **Import wizards: nameless and misnamed controls.** On Dataset Import, the
  column-type selects announced only their value, and the skip checkbox's
  spoken name included the type select's current value and changed with it.
  On Conversation Import, the four Map Columns selects had no name and the
  required ones said nothing about being required; every speaker row's
  controls shared one name (six *Facilitator* checkboxes, six colour buttons);
  and the *Conversation Name* field announced its example text, as did Dataset
  Import's name, description and source fields, while Document Import's name
  field had no name at all. Every control names its column, speaker, file or
  field now, and a required field says so. (#902, #903, #904, #905)

- **The *Axis range* minimum and maximum inputs shared one label.** The
  minimum's spoken name absorbed the maximum's value and the maximum fell back
  to the word *Auto*. Each is named now. (#906)

- **Memos & Notes: the hidden pane stayed in the keyboard's Tab order.** With
  one view selected, the other pane's six filter buttons could still be
  reached by Tab while a screen reader was told they did not exist. The
  collapsed pane is inert now. (#910)

- **The memo button on the coding workbenches said *Delete* but archived, and
  hid from keyboard users.** It is named *Archive memo* followed by the memo's
  opening words, and it stays visible while it has keyboard focus. The four
  memo actions on the Memos page (archive, edit, restore, delete permanently)
  each name their memo too. (#912)

- **Editing a cell in the data grid announced nothing useful.** The drop-down,
  number and text editors had no spoken name and the long-text editor said only
  *Edit cell value*; each now names the variable being edited. (#914)

- **Four smaller naming fixes from the same accessibility pass:** the *Add
  participant table* button now announces its visible label (the explanation
  is its description, #907); the *All …* filter tab on the Conversations,
  Documents and Datasets lists no longer runs its count into its label
  (#908); the data grid's caption pluralises correctly for one column or one
  record (#909); and the merge wizard's eight coder-mapping drop-downs are
  named *Bring in ‹coder› as* (#913). The *Add Variable* dialog also stops
  pointing screen readers at a description that was never rendered (#911).

- **The variable list in the analysis sidebar could be drawn on top of the
  controls below it.** On Relationships & Comparisons, expanding a dataset
  squeezed the variable list to nothing while its search box and tabs kept
  drawing where they were — so the Correlations/Comparisons buttons and the
  Data options were rendered over them and both became unreadable. It happened
  at ordinary window sizes, and appeared to strike at random because expanding
  a dataset is what triggered it. The sidebar now scrolls as a whole, each
  section keeps its own height, and the variable and group lists scroll within
  a bounded area. Section headings stay pinned while you scroll. (#894, #529)

- **Comparing two canvases no longer offers to change them.** The comparison
  view is a read-only diff, but each embedded chart, quote, memo, callout and
  image still showed a working *Remove from canvas* button, an *Add tag*
  button, and a *Remove from Theme* item in its right-click menu. Those are
  gone while comparing. A tag that has already been applied stays visible —
  it is part of what you are comparing. (#893)

### Security

- **Updated the YAML parser inside the desktop app's update checker** (js-yaml
  4.3.2). The new version bounds the work a crafted update feed could make the
  parser do. The feed comes from this project's own release page over TLS, so
  the practical exposure was low; the fix is a dependency bump with no change
  in behaviour. (#918)

## [1.5.1] - 2026-09-06

### Added

- **Ratings on observation clips and text responses.** The rating strip that
  1.5.0 offered on conversation and document transcripts now opens on the
  observation workbench and on Text Coding too — after applying a code that has
  a scale, from the keyboard, the row menu or the chip's `+`. On every coding
  surface, **`r`** re-opens the strip for a code you have already applied, and
  the row's right-click menu lists a *Rate "…"* item per ratable code. The
  keyboard-shortcuts dialog and the status bars name the key.
- **Ratings on text responses reach the study workbook.** The `Ratings` sheet
  gains rows for dataset-cell ratings, named by dataset and column, with a new
  trailing `Record` column carrying the response's record identifier.
- **The import preview counts canvases.** The "what's in this file" summary
  shown before a `.mmproject` import now lists canvases beside conversations,
  documents, datasets and observations. The count had been written into every
  exported file since the canvas shipped and never reached the preview.
- **Four configuration variables are documented.** `MM_AUTO_BACKUP_INTERVAL_HOURS`,
  `MM_AUTO_BACKUP_MAX_COUNT`, `MM_SESSION_EXPIRE_HOURS` and `MM_CSRF_ENABLED`
  have been honoured for months and named nowhere; they are in the README's
  configuration table now.
- **Codebook files carry rating scales.** A `.mmcodebook` export now includes
  each code's declared rating scale, and importing one declares it on the new
  code (the import result says how many arrived with a scale). The REFI-QDA
  `.qdc` format has no place for a scale and stays without one.
- **Merging codes says what happens to ratings, before and after.** The merge
  dialog notes when two codes have different rating scales, or when the code
  you keep has none; the confirmation names any rating differences flagged for
  reconciliation and any ratings kept on a code that cannot show them yet.
- **Merging a colleague's project says when scales differ.** The reconcile
  step shows each incoming code's rating scale and warns when folding it into
  one of yours would cross scales; the final report counts the ratings that
  did not fit.

### Fixed

- **Merging one code into another could put ratings outside the target's
  scale.** The merge now refuses, naming how many ratings would not fit and
  what to do, instead of moving them silently; a duplicate application's
  differing rating is kept as a reconciliation difference rather than deleted.
- **Merging a colleague's project could import ratings the receiving code's
  scale cannot hold.** Such a rating now arrives as a flagged difference on an
  unrated application, never as a rating, and non-numeric values in the file
  are dropped rather than stored.
- **Participant actions now say whose record they act on.** On the Participants
  page every row offered *Edit*, *Remove this participant's data* and *Delete
  record* under those exact words — thirty rows, ninety controls, none naming
  the person. A screen-reader user had no way to tell whose withdrawal request
  they were about to send. Each names the participant now.
- **Two "Expand" controls said only "Expand".** The category rows in the
  qualitative code picker and the dataset rows in the codebook's hide panel gave
  no clue which section they opened; they name it now.
- **A value-label row could be announced as invalid with no reason given.** When
  the editor was set to stay quiet until you type a label, an untouched row was
  still marked invalid and pointed at an explanation that was not on screen.
- **Four controls announced as an unlabelled "button".** Moving between documents,
  the previous/next arrows and the document picker had no spoken name — the
  arrow at each end of the list was silent even to a mouse-over tooltip. And
  when editing a code's description, the tick and cross that save and discard
  the edit were indistinguishable to a screen reader. All four are named now.
- **A screen reader did not hear the merge dialog's rating-scale warning.** The
  note explaining what happens to ratings when two codes are rated on different
  scales was on screen but was replaced by the words "Rating scales" when the
  dialog and its Merge button were announced. The full sentence is now read out
  on both — the warning matters most on an action that cannot be undone.

- **Six controls that told a screen reader nothing.** The sort controls on the
  Conversations and Documents lists, the File Encoding chooser when appending to
  a dataset, and both target choosers in the Memos panel's new-memo form
  announced only their current value and no name at all. They are named now.
- **Every "Quote" button on the Text Coding view said only "Quote".** With
  fourteen responses on screen, a screen-reader user heard the same word
  fourteen times with nothing saying which response each one acted on. Each
  names its record now (or, in the By Record view, its column). (#892)

- **Removing a code from a text response could delete a colleague's coding.**
  In a multi-coder project, the single remove gesture on Text Coding was not
  scoped to the coder making it and could remove the lowest-numbered coder's
  application instead of your own. It now removes only yours. (#879)
- **A rating given quickly after applying the code could show as "not rated".**
  On documents and observations, a rating committed before the apply had
  finished refreshing the page was overwritten by that refresh; the server had
  the rating, the chip did not. (#881)
- **Undoing twice in quick succession on an observation could leave a deleted
  code on screen** until the page was reloaded. (#881)
- **One refused undo could jam undo for the rest of the session.** If the app
  declined to reverse a step — for example a rating on a code no longer applied
  to that segment — the history stopped there: every later Ctrl+Z retried the
  same impossible step and nothing behind it could be reached again without
  reloading the page, which discarded the history anyway. A step the server
  settles is now dropped from the history, and says so; a step that failed for a
  passing reason, like a dropped connection, is kept so you can retry it. (#874)
- **Coding quickly could silently discard a code.** While one action was still
  saving, the next was dropped with no request and no message — pressing two
  code keys in succession at ordinary coding speed applied one and lost the
  other. Actions are now queued and applied in order. (#877)
- **Undoing a code removal could bring the code back without its rating.** The
  chip's `×` and the multi-clip removal on the observation workbench both
  re-applied the code bare. Every removal door now restores the rating it
  captured. (#875, #876)
- **A code's rating bar could stretch across the whole page** on the
  reconciliation grid — every other coder's cell and the consensus cell, on the
  one screen whose job is comparing ratings. (#878)
- **Two screens had no room for content at 200% zoom.** The Text Coding view and
  the observation workbench filled the entire window with their own toolbars, so
  no responses or clips were visible at all. Both now show their content at that
  zoom level, with nothing hidden at normal window sizes. More of this work is
  still to come. (#880)

### Security

- **Updated the rich-text editor behind the Canvas** (Tiptap 3.31.3, which
  carries prosemirror-view 1.42.3) — the new version fixes a clipboard
  vulnerability in the editor's paste handling. The Canvas is a paste target, so
  the fix applies directly. (#872)

## [1.5.0] - 2026-09-02

The reliability release. Two features that go together: every reliability
coefficient now reports how precise it is, and a code can carry a rating scale
so coders can record *how much* — with agreement on those ratings measured the
same way agreement on the codes themselves is. Recode rules also learn to band a
continuous variable into groups.

### Added

- **Confidence intervals on the reliability coefficients.** Cohen's κ carries an
  analytic 95% interval and Krippendorff's α a cluster-bootstrap one, shown inside
  the Reliability tab's cells, with a note when the interval spans an
  interpretation cutoff. Unitizing α and time-binned κ deliberately report no
  interval, and say why.
- **Magnitude coding.** A code can declare a rating scale (minimum, maximum, step,
  anchor labels), and a coder rates each application on it — "how much does this
  segment have this characteristic?". Unrated is a real state, never a zero. The
  Reliability tab gains a second table with one interval-metric α per rated code;
  the consensus layer carries the median rating and flags coders who differ by
  more than one step; the reconciliation grid gains *Ratings differ* and *Merge
  difference* review states; the coded-segments CSV gains three trailing columns
  and the study workbook a `Ratings` sheet. **In this release the rating control
  is offered on conversation and document transcripts; observation clips and text
  coding display ratings but cannot give them yet.**
- **Range bands in recode rules.** A rule can band a continuous variable
  (`18–24 → 1`, `25–34 → 2`, …) with inclusive, optionally open-ended bounds.

### Upgrade notes

- **Project files saved by this version do not open in 1.4.0 or earlier.** The
  `.mmproject` format is now version 6 (range bands and ratings are part of the
  file); older files still open here. A colleague on 1.4.0 cannot open a project
  you export from 1.5.0 — you both need 1.5.0 before exchanging `.mmproject`
  files. **`.mmbackup` is unaffected.**
- **Your database is upgraded on first launch, and a backup is taken first.** The
  upgrade adds empty fields for code rating scales, the ratings themselves, and
  recode range bands; it changes none of your existing data. As always, the
  automatic pre-upgrade backup is kept only for the five most recent launches —
  if you want a copy you control, take one before updating (Settings → Backup &
  Data).

### Changed

- **A refused action now says why.** When the server declines something with a
  reason — a rating on a retired code, a scale change that would strand existing
  ratings, changing the type of a variable that has a recode rule on it — the
  message shows that reason instead of a bare "Action failed".
- **Very large projects can now be shared, duplicated and merged.** The
  `.mmproject` limit was **500,000 dataset values**; it is now **4,000,000**.
  Both halves of the round trip were rebuilt to get there, because fixing only
  one produces a file that takes half an hour to read back. Measured on a real
  75,699-record survey with 41 questions (3.6 million values): exporting went
  from about two minutes to **80 seconds** and now uses a small fraction of the
  memory, and re-importing that file went from **26 minutes to under three**.
- **Importing a project no longer freezes the rest of the app** while it runs,
  and neither does exporting or duplicating one.

### Known limit

- **Memory on very large project files.** Reading a `.mmproject` file still holds
  the whole file in memory while it is unpacked — about 2.6 GB for a 3.6-million-
  value project. That is now the thing that limits project size, rather than time.
  It affects sharing and merging only; **`.mmbackup` is unaffected at any size.**

## [1.4.0] - 2026-08-27

A corrective release, and a large one. Most of it is work that makes existing
features hold up on real research data — a 75,699-record survey, a fully coded
transcript, a project with hundreds of variables. The dataset workspace is
reorganised into two views, recoding can now produce a new variable instead of
overwriting the old one, and several numbers the app reported are now correct.

### Upgrade notes

- **Your database is upgraded on first launch, and a backup is taken first.**
  This release adds two fields recording where a derived variable came from. The
  upgrade is quick even on very large projects, and it does not change any of
  your data. As always, the automatic pre-upgrade backup is kept only for the
  five most recent launches — if you want a copy you control, take one before
  updating (Settings → Backup & Data).
- **Project files are unchanged.** `.mmproject` and `.mmbackup` files work in both
  directions with 1.3.2. A colleague still on 1.3.2 can open a project you export
  from 1.4.0; they will simply not see the new "derived from" note on variables.
- **The recoding page moved.** It is now *Variables*, alongside *Data*, on every
  dataset. Old links and bookmarks redirect automatically.
- **Applying a recode rule is now something you ask for.** Previously, saving your
  first rule for a variable applied it immediately, and deleting the rule in
  effect could rewrite the variable's numbers again. Neither happens now — see
  *Changed*.

### Known limit

- **Very large datasets and project files.** Projects containing more than
  **500,000 dataset values** cannot yet be exported as a `.mmproject` file, and
  Mixed Measures will say so rather than failing part-way. Datasets themselves can
  still be imported and analysed well past that point. **Your backups are not
  affected** — `.mmbackup` works at full size, so your data stays protected. What
  this limit reaches is *sharing* a project with a colleague, *duplicating* one,
  and *merging*. Raising it needs both halves of the round trip rebuilt together,
  and that work is scheduled for the next release.

### Added

- **A dataset now has two views: Data and Variables.** *Data* is the grid of
  records. *Variables* is where a variable is described — its name and label, its
  type, its value labels, which values count as missing, and its recode rules —
  with the rules visible on screen while you edit the dictionary.
- **A recode rule can produce a new variable, leaving the original untouched.**
  Choose *Recoded variable…* from the *Add* menu on the Data view, or derive from
  a rule in the Variables view. The new variable records which variable and which
  rule produced it.
- **Histograms, box plots, and Q–Q plots.** A continuous variable draws a
  histogram rather than one bar per distinct value; group comparisons draw a box
  plot; and the Q–Q plot states the plotting convention it used.
- **A frequency distribution states its margin of error.**
- **Reliability reports per-item diagnostics** — alpha if each item were dropped,
  and item-total correlations — and no longer reports an undefined coefficient as
  zero.
- **The comparisons panel says whether you need the non-parametric test**, rather
  than leaving the assumption checks for you to interpret.
- **Declare one missing-value vocabulary across many variables at once.** Survey
  exports typically use the same handful of codes for "Refused", "Don't know" and
  "Inapplicable" in every column; declaring them one variable at a time was the
  only option before.
- **A withdrawal report.** For a given participant, the app can now say what data
  traces back to them and where it lives — counts and locations, never the text —
  and honour a withdrawal by redacting rather than deleting the links that make
  the request answerable in the first place.
- **Jump to a record, and land on it from search.** A record number takes you
  straight to its page in a large dataset, and a search hit opens the record it
  found rather than the first page.
- **Re-derive a variable whose source has drifted**, and re-key a rule that a
  relabel invalidated, instead of rebuilding either by hand.

### Changed

- **Applying a recode rule to the variable it sits on is now a deliberate act.**
  Three paths used to apply a rule without asking: saving the first rule for a
  variable, deleting the rule in effect, and promoting another. A rule in effect
  rewrites every stored number in its variable and there is no undo, so it is now
  something you choose — *Apply to this variable…* — and the rest leave your
  numbers exactly as they are. Value labels are unaffected; they work as before.
- **Every saved rule says whether it is in effect** — "In effect" or "Not
  applied" — where before there was an unlabelled star.
- **Imports are limited by cells, not file size.** The limit is 4,000,000 cells
  (records × variables), which is the thing that actually costs time and memory;
  a file's size in megabytes varies four-fold between formats for identical data.
- **Declared-missing values are now blank in R and Excel exports**, and the data
  dictionary carries a Missing Values column so the distinction between "Don't
  know", "Refused" and "Inapplicable" is not lost. The two exports previously
  disagreed about which cells counted.
- **Exports are given up to 15 minutes.** A large Excel export could take longer
  than the app was willing to wait, and a successful export was being discarded
  after the fact.

### Fixed

- 🔴 **Statistical tests could not run in the installed app at all, and now can.**
  In 1.3.1 and 1.3.2, every group comparison — t-test, ANOVA, Mann-Whitney,
  Kruskal-Wallis — failed with a server error in the packaged desktop app. The
  statistics library was not fully included when the app was bundled, and the
  missing piece was only reached the moment a test ran, so nothing detected it
  until the app was installed and used. Descriptive statistics, frequencies,
  charts and everything else were unaffected. **If comparisons have been failing
  for you, this release fixes it** — no change to your data or projects is needed.
- **Large surveys work end to end.** A real 75,699-record, 41-variable survey
  could not be previewed, imported, opened, or deleted. All four are fixed:
  previewing no longer times out, importing writes in batches instead of one
  round trip per record, opening a dataset loads a page at a time, and deleting
  is handed to the database rather than loading every row to delete it.
- **A long export no longer freezes the whole app.** Running a large export made
  every other part of Mixed Measures unresponsive for the duration — over three
  minutes in the worst measured case, now under eight seconds.
- **Text Coding no longer fails on a dataset with several open-text variables.**
- **The qualitative coverage figure was wrong on fully coded text.** A column
  where every substantive response had been coded reported 90%, because cells the
  workbench hides by default were counted in the total but could never be coded.
- **Canvas: comparing a snapshot showed one theme's text under another theme's
  heading**, and comparing against a snapshot that had rotated out drew a
  difference it had not actually established.
- **The Variables view's detail pane had no surface of its own**, so it showed
  through to the page behind it — grey in light mode, and the darkest region on
  screen in dark mode.
- **Relabelling a variable is refused when the stored number is not the code the
  label implies**, which would otherwise have rewritten responses to their
  opposite.
- **A declared answer option nobody chose is now a row of the cross-tabulation,
  but not a row of the test** — chi-square and Cramér's V run on what was
  actually observed.
- **Chi-square says when its approximation is unreliable** rather than reporting
  a p-value that should not be read.
- **A codebook exported by QualCoder was rejected** because of an invisible
  marker at the start of the file.
- **R exports: a factor's levels are written in the same form as the data**, so a
  variable no longer silently arrives empty in R.
- **A saved figure records the filters it was saved under**, so reopening it does
  not silently show a different population.
- **Accessibility:** the variable list, saved rule cards, and every rule action
  are reachable from the keyboard; several controls that were announced only by a
  tooltip now have real names; and the toolbar no longer scrolls out of reach at
  200% zoom.

## [1.3.2] - 2026-08-15

A security and packaging patch. There is no new capability here and nothing in
your projects changes. **Linux users should update**: the AppImage published up
to and including 1.3.1 could load code from the folder it was launched from.

### Upgrade notes

- **Linux (AppImage): please update, and prefer launching from a folder only you
  can write to.** Every Mixed Measures AppImage up to 1.3.1 was built with a
  packaging tool that wrote a startup script placing the *current working
  directory* on the system library search path. Anyone able to write a file into
  the folder you launch the AppImage from could therefore have had their code
  loaded into the app. This was a defect in the build tool, not in Mixed Measures'
  own code, and it is fixed by rebuilding with the corrected tool — so it is fixed
  simply by installing 1.3.2. There is no sign it was exploited, and it did not
  affect the Windows or macOS builds.
- **Windows: this release changes how updates verify their signature.** The
  publisher name the updater checks a download against moved as part of the
  packaging upgrade. Updating to 1.3.2 works normally; the change matters for
  updates *after* it.
- **Everyone else: nothing to do.** No database migration, no format change, and
  `.mmproject` / `.mmbackup` files are unaffected in both directions.

### Fixed

- **Linux AppImage: arbitrary code could be loaded from the launch directory**
  (CVE-2026-54672, high). The generated startup script set `LD_LIBRARY_PATH`,
  `PATH`, `XDG_DATA_DIRS` and `GSETTINGS_SCHEMA_DIR` with a trailing empty entry,
  which the dynamic linker resolves to the current directory. Fixed by upgrading
  the packaging toolchain; the corrected script guards every one of those
  variables.
- **The "could not start" dialog mangled non-English folder names.** When the
  backend failed to start, the recovery message names the folder it could not
  open — and any character outside the Windows default encoding was replaced or
  dropped, so the dialog could point at a path that does not exist. It now
  carries its own text encoding end to end. A folder name containing a
  non-breaking space was corrupted by a separate bug in the same message and is
  fixed too.
- **Merging a colleague's copy of a project no longer accepts edited transcripts.**
  If two people held the same project and one corrected the wording of a segment,
  a merge would keep one side's text while re-anchoring the other side's
  highlights onto it — silently attaching quotes to words nobody had quoted. The
  merge now refuses, names the affected segments, and asks which text is correct.

### Changed

- The desktop packaging toolchain (electron-builder) was upgraded a major
  version, and the Python bundler is now pinned exactly so a given release is
  always built by the same toolchain.

## [1.3.1] - 2026-08-14

A correctness and accessibility release. No new capability to speak of — this
fixes numbers that were wrong or wrongly labelled, finishes the qualitative
Canvas that 1.3.0 shipped with a stated limitation, and makes a large part of the
app reachable without a mouse.

### Upgrade notes

Please read these before updating. Several of them change numbers you may
already have written down or reported.

- **If you reported an effect size from a group comparison, check which
  statistic it was.** The comparison table chose its effect-size heading from the
  **number of groups** while the number itself came from the **test that ran**.
  Where those disagreed — a Welch's t-test across three groups is the common
  case — the table showed Cohen's *d* under an ω² heading, and the tooltip
  described it as a negative η². The heading, the tooltip and the value now all
  come from the test. Nothing about your data changed, but a figure copied from
  that table may be labelled with the wrong statistic.
- **The group-comparison CSV and the screen now report the same effect size.**
  The export wrote η² while the screen showed ω². If you have both a file and a
  screenshot from the same analysis, they will have disagreed; the file now
  matches the screen.
- **Significance stars in exports now follow the thresholds you chose.** The CSV
  always marked significance at the conventional .05/.01/.001 levels regardless
  of the levels set for the analysis. If you changed those levels, the stars in
  files exported before this release do not reflect them.
- **A statistic that cannot be computed now says so instead of showing `0.00`.**
  A correlation with too few values, a comparison with an empty group, a test on
  data with no variance — all previously displayed `0.00`, which reads as *no
  relationship* when the truth is *not computable*. These now show `—` with the
  reason. **Re-check any table where you recorded a zero:** some of those zeros
  were real measured zeros and some were this.
- **A scale score now states what it averaged and over how many people.** A
  crosswalk scale score is the unweighted mean of its items' means. It previously
  showed a single pooled *n* that summed each item's respondents — so a score
  built from a 1,000-response item and a 10-response item quoted *n* = 1,010,
  when no single estimate rests on 1,010 people. It now reads `3 items · n
  210–260`, with the pooled total named as a total in the tooltip. The figure
  labelled "95% CI" is computed **across items**, not across respondents, and is
  now labelled as such — any confidence interval reported from a scale score
  should be re-described. The score also now warns when its items are measured on
  different scales (a 1–5 item averaged with a 1–7 one), at the point where the
  score is created and again where it is read.
- **Note numbers in the Excel export are real numbers now.** Notes on documents,
  observation clips and dataset cells were all stored as `0`, so the export wrote
  `N-0` for every one of them while the workbench showed a sensible number. They
  are numbered per source now — and **gaps are correct**: deleting note 2 leaves
  1 and 3.
- **Quote positions in text containing emoji or rare CJK characters are repaired
  on first launch.** Where a quote sat in a segment containing such a character,
  the stored position drifted and the quote could resolve to the wrong words in
  exports and on the Canvas. This is corrected automatically the first time you
  open this version. Ordinary text was never affected, and nothing needs to be
  re-quoted by hand.
- **Some things look different.** Text boxes, dropdowns and outlined buttons now
  have a clearly visible border — they were nearly invisible against the page.
  Dimmed text on selected and now-playing rows is darker, several status and
  source colours were adjusted to meet contrast minimums, and a few error
  messages that were almost unreadable now aren't. Nothing moved; only contrast
  changed.

### Added

- **Text size control.** Settings → Appearance now has a text-size setting with
  **Ctrl/Cmd +**, **−** and **0** shortcuts, and the choice persists across
  restarts. The packaged desktop app previously had no way to enlarge text at
  all.
- **A split says what it left behind.** Splitting a segment carries its quotes
  onto the halves; where a quote had a note attached, the split now tells you how
  many notes stayed with the original rather than moving them silently.

### Changed

- **Qualitative charts can be embedded in a Canvas.** 1.3.0 shipped with this as
  a stated known limitation — code frequency, co-occurrence, saturation,
  comparisons, the summary table and the timeline could be saved as materials and
  then rendered as an empty "No data configured" box. All of them draw now, they
  export as images alongside the quantitative charts, and a material whose source
  has since been deleted says so instead of rendering blank. **That limitation is
  retired.**
- **The qualitative Sort control now moves the codes.** Choosing Alphabetical or
  Count with codes on the row axis left them in import order, and the Custom
  order — which you could author by dragging — never reached a chart at all. All
  four orders now apply to the code axis of the heatmap, bar and stacked bar, and
  a custom order travels with a chart saved to a Canvas.
- **Codes come before Notes** on every coding surface, consistently.
- **Declaring a missing value tells you what it did** to the column, rather than
  reporting only when it failed.

### Fixed

**Analysis and exports**

- The Descriptives summary table now takes every number from one source, so its
  counts, percentages and per-source columns follow your selection instead of
  mixing a selection-scoped count with a project-wide percentage.
- Its per-kind columns follow the selection too: an observations-only selection
  no longer reports "Conv. 1, Participants 11" for a selection containing
  neither.
- The comparison table explains a blank cell (too few usable values in a group)
  instead of leaving it empty.
- Every group-comparison export gets its own filename, so a second export no
  longer silently overwrites the first.
- Chart exports keep non-Latin characters in the filename — a wholly non-Latin
  chart name previously produced a file called `.png`.
- The Code-Conversation Matrix and the study CSV cover documents and observations
  as well as conversations.

**Coding, quotes and notes**

- A bulk code that partially fails is reported as a failure. Rows could
  previously be left painted as coded, with attribution, when nothing had been
  applied.
- A quote taken from a document carries its source on the Canvas and in every
  export; it previously had none.
- Dragging a quote onto a Canvas theme now produces the same embed as inserting
  it — the dragged version lost its text, its attribution and its clip link.
- Observation notes appear on the project-wide Memos & Notes page, and memos on
  documents and observations show a proper label and filter instead of a raw type
  name.
- Merging a colleague's project no longer disturbs quote positions that were
  already correct.

**Desktop app**

- A startup failure the app cannot recover from now shows what happened and what
  to do about it, instead of "the local engine exited unexpectedly" — including
  when the message contains a non-English path.
- Only one dialog appears when startup fails, and it is the one that names the
  cause.
- Canvas snapshot rotation no longer depends on which of two snapshots taken in
  the same second is judged older.

**Accessibility**

- The codebook tree, the source picker and the code picker are reachable and
  navigable by keyboard, and announce their structure and position instead of a
  flat list.
- The variable-group grid costs one tab stop with arrow-key movement inside it,
  rather than one tab stop per cell.
- A clip list tells a screen reader how many clips it has, rather than how many
  happen to be on screen.
- Colour swatches and menus on a code row no longer announce as unavailable while
  being fully operable.
- On a frozen observation, splitting and merging explain that the clip set is
  frozen instead of vanishing from the keyboard entirely.
- A code chip announces who applied it instead of reading out the badge initials.
- The app is usable at 200% zoom and at narrow window widths without the page
  scrolling sideways.
- Charts, tables, popovers and dialogs carry names; the skip link works; and the
  focus indicator and text colours meet contrast minimums across both themes.

## [1.3.0] - 2026-08-02

### Upgrade notes

Please read these before updating. Several of them change numbers you may
already have written down or reported.

- **SPSS `.sav` data imported before this release should be re-imported.**
  v1.2.0 correctly kept values SPSS had flagged as user-missing (for example
  "99 = Refused") out of your statistics — but it did so by discarding them
  outright rather than storing them as missing, so a refusal and a genuinely
  unanswered question became indistinguishable, and you could no longer count how
  many people declined to answer. This release stores them, marked as missing.
  **Data already imported cannot be repaired in place** — those cells were never
  written, so there is nothing to recover from. Re-import the `.sav` file to get
  the full record. Datasets imported from CSV or Excel are unaffected.
- **Coverage percentages will drop for recordings whose length was previously
  unknown.** `.mov` and `.webm` recordings never had their duration read, so
  coverage was measured against the end of your last clip rather than the end of
  the recording — which the coding itself defines, so it always read close to
  100%. The app now reads the true length on startup and coverage is measured
  against it. On one test project this moved a recording from 50.0% to 26.4%.
  Nothing about your coding changed; the denominator was wrong and now isn't.
- **Project-wide intercoder reliability changes if you have a frozen, coded
  observation.** Frozen clips now count toward the project's kappa and
  Krippendorff's alpha alongside conversations and documents. Reliability figures
  from v1.2.0 are not directly comparable — recompute before quoting them.
- **The study CSV export replaces one column with two.** `conversation_name`
  becomes `source_type` + `source_name`, because that file now includes document
  segments (silently missing since documents shipped) and observation clips
  alongside conversation turns. Every other column keeps its name, so a script
  reading `segment_id`, `text` or `code_3` still works — only the source column
  moves.
- **Dragging a code or a note onto a segment has been removed.** It worked, but
  it was mouse-only with no keyboard equivalent, screen readers announced it as
  meaningless ids, and in three of the four coding surfaces codes advertised
  themselves as draggable with nowhere to drop. Dragging a note also could not be
  undone. Every gesture it offered has a better equivalent, all unchanged: click
  a code in the rail, use its number/chord shortcut, or attach a note from the
  Notes panel (which is undoable, and has a keyboard path).
- **Code text is now pure black on light-coloured codes.** Three of the sixteen
  code colours previously rendered their label below the WCAG AA contrast
  minimum. Every code chip, node and clip bar is affected, so your codebook will
  look slightly different.

**Known limitation:** qualitative charts (code frequency, co-occurrence, and the
other qualitative material types) still cannot be embedded in a Canvas. They are
correctly labelled as such rather than silently rendering as something else, and
the full set is planned for a following release.

### Added

- **Observations — code a recording with no transcript.** A recording of an
  *event* rather than a conversation — a classroom, a clinic visit, a home visit,
  a usability session — is now a source in its own right, coded directly on its
  own timeline. Import a recording on its own and start from an empty timeline,
  cut it into fixed intervals for interval-style coding, or seed labelled clips
  from a `.vtt`/`.srt` cue file; the wizard shows the clip count, the first clips
  and any warnings before writing anything. Mark and adjust clips from the
  keyboard (**I/O** for in/out points, **J-K-L** transport with frame stepping,
  0.1 s boundary nudges, typed timecodes, split and merge by time), with a follow
  mode that keeps the view on the playhead. Clips carry codes, notes and
  time-range quotes, and reach search, the Canvas and the qualitative analysis
  surfaces like any other source.
- **Coverage for observations** — what share of the timeline you have marked,
  with a jump to the next unmarked gap.
- **Reliability for observations, both ways of cutting.** Leave the clip set
  **open** and each coder marks their own boundaries — agreement is then a
  unitizing problem, reported as Krippendorff's alpha at 100 ms resolution plus
  time-binned kappa, with the bin size shown as part of the result and per-code
  prevalence beside every kappa. **Freeze** the clip set once the team agrees the
  cuts and every coder codes the same clips, which brings the ordinary kappa,
  side-by-side reconciliation and the consensus layer to video unchanged.
- **Timed analytics per code** — duration, frequency, rate per minute, share of
  session airtime, bout length, and a stacked codeline of the whole session.
  Because clips can overlap, per-code airtimes don't sum to covered time, and the
  table says so.
- **Re-use a recording across source types.** "Also code this as an observation"
  (and the reverse) copies the file rather than re-uploading it, leaving the
  original source and all of its coding untouched.
- **Declared value labels for numbers-only columns.** A CSV whose cells are bare
  codes (`1`–`5`) can now be given a code-to-label dictionary — during import or
  afterwards — and the column behaves exactly as if it had arrived from SPSS with
  labels attached. Appending a code-format file to a labelled column maps it
  correctly.
- **Declared missing values.** Any column can declare which of its values mean
  "missing" — individual codes, or a numeric range such as `-99 THRU -1` —
  through a three-way choice in the column dictionary: use the built-in defaults,
  declare that nothing is missing, or list your own values. Every analysis,
  grouping, chart, data-quality check and R export honours the declaration
  consistently, so a "Prefer not to say" no longer counts as a real response
  anywhere. SPSS files bring their own declaration with them.
- **Observations appear across the app** — a card and stat on the project
  Overview, a fourth import path, a search filter, and inclusion in the
  qualitative analysis surfaces.

### Changed

- Code and note drag-and-drop was removed from the coding workbenches; see the
  upgrade notes above.
- Code label text now uses pure black or white for contrast, whichever the code's
  colour requires; see the upgrade notes above.
- The Excel study export spans all three source types and gains a **Quotes**
  sheet. On one real project this added 68 document rows that had never reached
  the workbook.
- REFI-QDA codebook exchange (`.qdc`) now uses the namespace the standard
  actually specifies. Files exported by earlier versions used a malformed
  namespace and would not open in other QDA software; import accepts both, so
  existing files still work.

### Fixed

- **Value labels could invert a reverse-scored column**, rewriting every response
  to its opposite. This is now refused rather than applied.
- **Reverse-scored recodes reflected around the wrong midpoint** when a column
  contained a missing code — a mapping like `{Never: 1, Always: 5, Prefer not to
  say: 99}` was reflected around 100, silently scoring "Never" as 99. Missing
  values no longer define the scale, and affected recodes repair themselves on
  startup.
- `.mov` and `.webm` recordings now have their duration read correctly; existing
  recordings are filled in on startup.
- Descriptives were unreachable in projects that contained only observations.
- The project Overview no longer describes an observation-only project as empty.
- A clip quote is no longer lost when its clip is split or merged.
- The Canvas Materials drawer no longer renders a clip quote as a blank, nameless
  row.
- Diagnostic logging was silently disabled in the packaged app, so failures that
  were caught and logged — a failed automatic backup, for instance — left no
  trace. Logging works again.
- `/analysis/integrated` reaches the Canvas again instead of redirecting to the
  project list.
- Merging a colleague's copy of a project now respects a frozen clip set from
  both directions: their clips can no longer be silently added to an observation
  you have frozen, and you are no longer told to "re-segment to match" when your
  own cuts are legitimately still open.
- Dependency updates clearing four advisories, including one in the shipped
  desktop tree.

## [1.2.0] - 2026-07-11

### Added

- **Video coding.** Conversations can now carry a video recording (`.mp4`,
  `.mov`, `.webm` — up to 4 GB) alongside or instead of audio. The video plays in
  a pane beside the transcript with the same timestamp synchronization as audio,
  so focus-group and observation footage can be coded without leaving the
  workbench. A recording — audio or video — can also be attached directly in the
  conversation-import wizard rather than afterwards. Automatic backup snapshots
  deliberately exclude video to stay small; downloaded backups include it by
  default, with an "Include video" option in Settings.
- **SPSS `.sav` dataset import.** Import and append `.sav` files anywhere you can
  import a CSV or Excel file. SPSS's own value labels, scale order, and
  user-missing codes come across, so an ordinal variable arrives with the order and
  the codes it was recorded with — a 0–3 scale stays 0–3 — instead of being guessed
  from the text. Values flagged as user-missing in SPSS (for example "Refused") are
  treated as missing rather than as an extra scale point.
- **Participant-ID columns now link your data automatically.** Columns like
  "Participant ID" or "Respondent" are recognized as identifier columns
  (previously they were discarded as import noise) and can link dataset rows to
  the project's participants — during import, when appending, or retroactively
  from the dataset view — so a person's survey record and their interview turns
  connect without hand-matching. Existing manual links are never overwritten, and
  ambiguous (duplicated) identifier values are left unlinked rather than guessed.
  The dataset view's per-row Link popover can also create a new participant from
  the row's ID in one step, and R exports carry identifier columns as plain
  character ID columns for joining external data (leading zeros preserved, no
  statistics computed on IDs).
- **Automatic updates.** The desktop app now keeps itself current: it checks
  quietly on launch and every few hours, downloads new versions in the
  background, and installs only when you choose "Restart to update" (or on your
  next quit) — never mid-work. Choosing "Restart to update" takes a fresh backup
  first. The check sends only the app's version and platform to github.com,
  nothing else, and can be switched off in Settings → Software update. This makes
  v1.2.0 the last release that has to be downloaded by hand.
- **Citation support.** A `CITATION.cff` file makes GitHub render a "Cite this
  repository" entry, and **Settings → About & citation** shows the running version
  with copyable APA and BibTeX references. Cite the version you analyzed with —
  it is part of what makes an analysis reproducible.
- The README now states support expectations (solo maintainer; Issues for bugs,
  Discussions for questions) and links the citation formats.

### Fixed

- Conversation import matches speaker names to participants after trimming
  stray spaces, so a trailing space in a CSV speaker label no longer silently
  creates a duplicate participant.
- Reverse-scored recodes now reflect a scale about its own midpoint. Scales
  numbered from 1 are unaffected; a scale numbered from 0 no longer reversed into
  values outside its own range.
- **SPSS import: partially-labelled scales import at full width.** SPSS files
  routinely label only a scale's endpoints (1 = "Not at all" … 7 = "Extremely");
  those scales previously imported as two-point scales and quietly dropped every
  mid-scale answer. Unlabelled in-range codes now become scale points, codes
  outside the scale surface as a warning instead of vanishing silently, and a
  label span too wide to be a scale (1 = "Low" / 100 = "High") imports as plain
  numbers.
- **R export converts ordinal and binary factors back to their real codes.**
  Exported scripts previously used R's positional factor coding, which shifted
  means for 0-based scales, diverged correlations for gapped code sets, and could
  error outright on statistical tests over ordinal columns.
- Appending rows to a reverse-scored column re-applies the reverse scoring to the
  new rows (they previously landed forward-coded next to reversed neighbors).
- The SPSS row-count cap now binds while reading the file, so a file whose header
  under-reports its size can no longer exhaust memory.
- Dropping an `.xlsx` or `.sav` file onto the Datasets page now opens the import
  wizard (previously only `.csv` was accepted there).
- The BibTeX citation renders on screen in Settings, so it remains reachable when
  the browser clipboard is unavailable (plain-http deployments).
- **Leaving the import wizard while a recording is still attaching is now safe.**
  A recording that finishes attaching after you navigate elsewhere announces
  itself with a notification instead of yanking you into the workbench — and a
  failed attach shows a notification instead of failing silently (previously the
  conversation simply had no recording, with no message at all). Import warnings
  also now survive the recording-failed path: they appear on the failure card and
  after a successful retry.
- The conversations list shows a just-attached recording immediately, instead of
  serving a cached "no recording" state for up to a minute.
- Uploads that fill the disk now report "not enough disk space" reliably — the
  earlier phase of the upload pipeline previously reported a generic server error.
- Very large recording uploads on a slow connection no longer time out just short
  of completion (the timeout ceiling now covers a maximum-size file at the
  slowest assumed transfer rate).
- **SPSS import: two codes sharing one value label stay distinguishable.** Each
  duplicated label is suffixed with its code ("Agree (1)" / "Agree (2)") instead
  of the two answers silently collapsing onto one number.
- SPSS import: values declared missing on *text* variables (for example "XX" or
  "SKIP") now import as missing instead of as answers.
- Reverse-scored recodes with a non-numeric entry in the mapping (for example a
  "not scored" label) now reverse the numeric values consistently everywhere —
  previously a single such entry could leave individually edited cells
  un-reversed while bulk-applied cells were reversed.
- Editing a scale's recode mapping now also updates the column's stored scale
  metadata, so exports and appends that fall back to it can't see pre-edit codes.
- Creating a category-grouping recode as a column's first recode now clears the
  column's numeric encoding, matching what editing one already did.

## [1.1.1] - 2026-07-03

### Fixed

- The "Add coder" entry point now appears in Settings (Coder identity) and in
  the projects-screen coder menu, including on single-coder installs.
  Previously the only place to add a coder was a menu that exists only inside
  an open project, which left the team-coding features hard to discover.

## [1.1.0] - 2026-07-03

### Added

**Team coding.** A project can now be coded independently by several
researchers and brought back together.

- Coder identities: a coder roster with quick switching, per-coder attribution
  badges on every coding, a per-coder visibility filter, and coder archiving.
- Blind coding: on multi-coder projects, colleagues' codings are hidden by
  default while you code; revealing them is a deliberate, logged action.
- A derived consensus layer (majority agreement across coders) that recomputes
  automatically as coding changes, with a coding-layer selector (your coding
  vs. consensus) on the analysis and codebook surfaces.
- A reconciliation view showing each coder's codes side by side per segment,
  with disagreements flagged — reconcile by editing your own layer inline.
- Inter-rater reliability: Cohen's kappa (two coders), Krippendorff's alpha
  (more), and percent agreement — validated to match R's `irr` package
  exactly, and emitted into the R script export.
- Project merge for distributed coding: share a copy of a project with
  co-coders ("copy for coding"), then merge their coded copies back. Merging
  matches shared sources by stable identity, asks you to confirm how coders in
  the file map to coders on your machine, and walks you through reconciling
  codebooks that diverged while apart.
- A codebook freeze (soft lock) for distributing a stable codebook to
  co-coders.

**New import formats.**

- Excel workbooks (`.xlsx`) import directly as datasets, with a sheet picker
  and append support. Formula cells import their last-calculated values;
  legacy `.xls` and SPSS `.sav` files are not supported.
- Zoom and Microsoft Teams transcripts (`.vtt`/`.srt`) import directly as
  conversations — consecutive captions from the same speaker merge into turns,
  and cue timestamps carry over for audio sync.

**Analysis and navigation.**

- A codebook Overview treemap showing each code's share of coding at a glance
  (replaces the force-directed Network view).
- Duplicate project from the dashboard, and the projects list now orders by
  real last activity.
- In-vivo coding: creating a code while text is selected prefills the code
  name with the selected text.
- Text-coding "randomize order" now actually shuffles and takes an optional
  seed for reproducible review passes.
- Dataset import discloses which values (N/A, "Don't know", refusals) will be
  treated as missing.
- R export gained additional ggplot2 chart types alongside the new
  inter-rater reliability block.

### Changed

- The coding workbenches are fully keyboard- and screen-reader-navigable (the
  virtualized transcript, document, and text lists expose proper listbox/grid
  semantics with focus management).
- Consistent terminology: open-ended dataset responses are called "text"
  throughout (previously a mix of "comment" and "text"), and analysis surfaces
  scoped by blind mode now label that scope explicitly.
- Visual consistency pass: one shared style for selected/active states across
  the app, larger click targets for color swatches, and workbench toolbars
  that wrap instead of clipping controls on small windows.

### Fixed

- A full numbers audit of displayed statistics, charts, and exports against an
  independent oracle (and real R): corrected bar-chart label alignment when
  zero-count groups are hidden, group counts shown next to comparisons,
  text-analysis denominators that could disagree with the coding-progress
  gauge, code-usage counts on multi-coder projects, and a negative chi-square
  edge case in the missing-data (MCAR) test. Exported `.mmproject` files and
  R scripts reproduce the app's numbers faithfully.
- Merging codes or categories no longer risks losing codings that were being
  reassigned in the same operation.
- Document notes now appear on the Memos & Notes page.
- Assorted smaller fixes: clearer error messages, recode tooltips, source
  filter labels, and copy corrections.

## [1.0.1] - 2026-06-20

### Fixed
- Windows installer is now re-signed with an RFC-3161 timestamp so the
  Authenticode signature stays valid after the short-lived signing certificate
  rotates. The v1.0.0 Windows installer began showing "Unknown publisher" once
  its certificate expired; this release restores the verified-publisher
  signature. macOS (Apple Silicon) and Linux downloads are unchanged.

## [1.0.0] - 2026-06-19

First public release. Signed installers for Windows and macOS (Apple Silicon),
plus a Linux AppImage, are attached to the release on the
[Releases page](https://github.com/gfchavez28/mixedmeasures/releases).

### Added
- Local-first desktop workspace for mixed-methods research: import datasets (CSV),
  documents (`.docx`, `.pdf`, `.txt`), and conversation transcripts (CSV, with
  optional synchronized audio).
- Three keyboard-driven qualitative coding surfaces (conversations, documents,
  open-ended text columns) over a shared codebook, excerpts, memos, and notes.
- Quantitative analysis: descriptives, group comparisons (t-test, ANOVA,
  Kruskal–Wallis, Mann–Whitney), correlation, cross-tabulation, reliability, and
  scale/domain aggregation.
- A shared participant/speaker identity spine linking survey records to interview
  speakers across sources.
- An integration **Canvas** for writing findings with live excerpts, memos, and
  analysis results embedded inline.
- Project portability (`.mmproject`), codebook exchange, R script export, and
  multi-format data export.
- At-rest database encryption (SQLCipher) and a layered backup system in packaged
  desktop builds.

[Unreleased]: https://github.com/gfchavez28/mixedmeasures/compare/v1.10.0...HEAD
[1.10.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.8.1...v1.9.0
[1.8.1]: https://github.com/gfchavez28/mixedmeasures/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.8...v1.6.0
[1.5.8]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.7...v1.5.8
[1.5.7]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.6...v1.5.7
[1.5.6]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.5...v1.5.6
[1.5.5]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.4...v1.5.5
[1.5.4]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.3...v1.5.4
[1.5.3]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.2...v1.5.3
[1.5.2]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/gfchavez28/mixedmeasures/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.3.2...v1.4.0
[1.3.2]: https://github.com/gfchavez28/mixedmeasures/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/gfchavez28/mixedmeasures/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/gfchavez28/mixedmeasures/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/gfchavez28/mixedmeasures/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/gfchavez28/mixedmeasures/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/gfchavez28/mixedmeasures/releases/tag/v1.0.0
