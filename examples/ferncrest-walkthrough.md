# Worked example: a complete mixed-methods study

**Trailhead Math evaluation — Ferncrest School District, 2024–25**

This walkthrough rebuilds the worked example from the raw files, start to finish.
You can also just open the finished project and take it apart — but building it
yourself is the fastest way to learn how the pieces of Mixed Measures fit
together.

The study is **explanatory sequential**: first the numbers show *which* schools
improved, then the interviews and focus groups explain *why*, and finally you
bring the two strands together on the canvas. Plan on an hour or two at an
unhurried pace.

Everything in the data is synthetic and fictional. A few realistic rough edges
are left in on purpose; the steps below point them out as you reach them.

---

## Before you start

Download and unzip the raw files. You should have three datasets and an earlier
fidelity round (CSV), eight principal interviews, four teacher focus groups, two
program documents, and a small teacher roster (`teacher_roster.csv`). Open Mixed
Measures and you're ready.

---

## Part 1 — The quantitative strand: which schools improved?

**1. Create the project.**
New project → name it *Trailhead Math Evaluation — Ferncrest School District,
2024–25*. A one-line description helps later: "Explanatory sequential evaluation
of a new math curriculum across eight elementary schools."

**2. Import the student assessments.**
Datasets → Import → `student_assessments.csv`. Let auto-detect type the columns:
the IDs, `School` and `Gender` come in as categorical; `Grade`, `Pre_Score`,
`Post_Score`, and `Math_Anxiety` as numeric. Untick the box under **Participant
Linking**: none of the students was interviewed. Name it *Student Assessments*.
This is 120 students across eight schools — three teachers per school, one at
each of grades 3–5. One quiet rough edge hides in here: student `S045`'s gender
is recorded as `M` where every other row spells out `Male`, so any chart of
`Gender` shows it as its own one-student category. Mixed Measures keeps imported
values as the file has them, so clean this up in the file before you import it, or
afterwards with a recode, as step 6 does for a misspelled school.

**3. Import the fidelity checklist.**
Import `fidelity_checklist.csv` as *Implementation Fidelity*. Untick the box under
**Participant Linking** here too: step 12 links the teachers by name. This is the spring
observation round: each of the 24 teachers has a classroom-observation
`Fidelity_Score` (0–100), their `Training_Hours`, and an `Observer_Notes` field.
Three of those notes read "N/A" — Mixed Measures treats "N/A" as missing, not as
a category, which you'll see reflected in the Data Quality tab.

**4. Import the school profiles.**
Import `school_profiles.csv` as *School Profiles* — one row per school, with
enrollment, the percentage of students on free or reduced-price lunch (`Pct_FRL`),
and the principal's last name.

**5. Append the earlier fidelity round.**
Open *Implementation Fidelity* and choose **Add**, then **Append from file...**, to add
`fidelity_december.csv` — an earlier observation round with the same columns. Untick
the box that links new records to participants.
The dataset grows from 24 to 48 rows, two per teacher. Look closely at the file
first: two December rows use teacher IDs `T3` and `T7`, where the rest of your data
uses `T03` and `T07`. That mismatch is the kind of join-key inconsistency real data
is full of; correct the two IDs in the file before you append it, so those two
teachers line up. (The finished reference project leaves them as they were.)

**6. See which schools improved.**
A couple of quick moves in the Quantitative workspace tell the headline story:

- On Student Assessments, choose **Add**, then **Computed variable**. Name it *Score
  Gain* and type `[Post_Score] - [Pre_Score]`. (Not a blank variable: Mixed Measures
  fills a computed one in for every row from the formula.)
- Run a **group comparison** of `Post_Score` by `School`, and another of
  `Score Gain` by `School`. Three schools (Maple Ridge, Brookside, Franklin) pull
  clearly ahead; Washington actually declines. Look closely at the group axis,
  though: *nine* groups, in an eight-school district. Two rows are misspelled
  `Frankin` — the same kind of stray value as the teacher IDs in step 5. This one
  you can mend in the app: open the dataset's **Variables** view, select `School`,
  and make a **Category Group** definition that sends *Frankin* to *Franklin*. Leave
  the other schools' boxes empty: they keep their names. Then choose **Create as new
  variable...** and compare by that variable: the comparison settles to eight schools. (**Observed
  values**, below the definition, counts the typo too: *Frankin*, 2. The finished
  reference project leaves it in place, so its headline ANOVA runs on all nine
  groups as imported.)
- A handful of `Post_Score` values are missing, all concentrated in the
  lower-performing schools. The **Data Quality** tab shows the missing-value
  summary and that the gaps aren't random — itself a finding.
- On the fidelity dataset, a **correlation matrix** of `Fidelity_Score`,
  `Training_Hours`, and `Years_Experience` shows training hours and fidelity
  moving together tightly.

So the numbers raise the real question: *why* did some schools pull ahead?

---

## Part 2 — The qualitative strand: why?

**7. Import the principal interviews.**
Import all eight `pi_*.csv` files as conversations. Map `Speaker` → speaker,
`Text` → text, and `Start` / `End` → the timestamps. Mark *Interviewer* as the
facilitator in each. Name them by school, e.g. *PI – Maple Ridge (Thomas)*.

**8. Import the teacher focus groups.**
Import the four `fg_*.csv` files as conversations (`Speaker` → speaker, `Text` →
text; no timestamps). Two files label the facilitator "Moderator" and two say
"Facilitator" — normalize them all to **Facilitator** as you map speakers, so the
four conversations stay consistent, and tick the **Facilitator** box beside each
*Moderator* too. One thing the file names hide: *High Gain B*
is half Jefferson teachers, and the district counts Jefferson as a moderate-gain
school.

**9. Import the program documents.**
Import `trailhead_implementation_guide.txt` and
`district_curriculum_report.docx` as documents, with paragraph segmentation. The
guide is the publisher's reference (it's where the 24-hour training minimum comes
from); the report is the district's own year-one write-up, charts included.

**10. Build a codebook.**
In the codebook, create a handful of categories and codes that capture the
themes you expect — for example:

- *Implementation Quality* — curriculum fidelity, pacing, materials use,
  reversion to old methods
- *Training & Professional Development* — training adequacy, coaching, peer
  collaboration
- *Leadership & Support* — principal engagement, classroom walkthroughs,
  protected planning time
- *Barriers* — competing priorities, material delays, staff turnover
- *Teacher Attitudes* — buy-in, skepticism, feeling unsupported

Write a one-line definition for each code; you'll lean on them when a passage
could go two ways. You don't need to match these exactly, and expect to add a
code or two as you read — the finished project added *Assessment misalignment*
on its first pass, because the district benchmarks came up everywhere.

**11. Code the transcripts.**
Work through the interviews and focus groups, applying codes to the passages that
say something about them, and leave the facilitator's questions uncoded. A
pattern emerges fast: the high-gain principals describe *protected training time*
and *regular classroom walkthroughs*; the struggling schools describe *cancelled
training*, *competing initiatives*, and, at Roosevelt, a *staff-turnover* crisis
that derailed everything. The finished project also **rates** one code —
*Training adequacy*, from 1 (well short of the 24-hour requirement) to 3 (met or
exceeded) — wherever a passage says how much training was received. You can code
the document paragraphs the same way.

**12. Link the people to their records.**
On the Participants page, link each of the eight principals to the matching row
in *School Profiles* (the `Principal` last name is the key). Then use
`teacher_roster.csv` to link each focus-group teacher to their **spring** row in
*Implementation Fidelity*: the fidelity file carries only teacher IDs, and the
roster is the key from a first name to an ID. Now a teacher is one identity
across what they said and how they were observed. Leave the students unlinked:
none of them was interviewed, so there is no one to link a student's row to —
they join the rest of the study by school instead.

**13. (Optional) Add a second coder.**
From the coder menu, add a second coder, switch to them, and code one high-gain
and one low-gain focus group on your own, so the two readings can be compared.
The finished project's *Sam Reyes* coded *High Gain A* and *Low Gain A* this way,
and differs from the lead coder in a few places, one rating included.

---

## Part 3 — Integration: bring the strands together

**14. Recode math anxiety so it points the same way.**
`Math_Anxiety` is scored so that *higher = more anxious*, which runs opposite to
the test scores. Apply a **Scale Map** recode that flips it
(`1→5, 2→4, 3→3, 4→2, 5→1`) so higher means *less* anxiety, matching the
direction of `Post_Score`. Now the two can be compared and correlated cleanly.

**15. Group the schools as the district does.**
On *Implementation Fidelity*, make a new variable, *Outcome group*, that groups
`School` the way the district report does: Maple Ridge, Brookside and Franklin
are *high gain*; Jefferson and Lincoln *moderate gain*; Garfield and Roosevelt
*flat*; Washington *declined*. Because the teachers are linked to their fidelity
rows, this groups the teachers too.

**16. Build the canvas.**
Open the canvas and lay out the argument with at least three themes:

- **Assessment Outcomes** — the `Post_Score`-by-school comparison.
- **Implementation Barriers** — quotes from the struggling schools' focus groups
  and interviews.
- **The Training Gap** — the guide's 24-hour minimum set against what teachers
  describe receiving.

Then add a **joint display**: in a section, type `/` and choose *Joint display*.
Group it by *Outcome group*, take the focus groups as one strand and
*Implementation Fidelity* as the other, and give it a row per construct — the
training teachers received (*Training adequacy* beside `Training_Hours`), teaching
it as designed (*Reversion to old methods* beside `Fidelity_Score`), principal
leadership. Pin a quote or two per group, record how the strands fit, and write
what the row means.

The joint display is where the quantitative "what" and the qualitative "why"
meet, and where they disagree. In the finished project they agree that the
high-gain schools trained their teachers and protected the time to teach the
program well — and disagree about how much training the middle schools got:
Jefferson's records show 26 to 30 hours, while its teachers describe 8 to 10.

---

## Where to go next

- Open the **finished project** to compare your build against a reference.
- Save an analysis with **Add to Materials**, then tick **R Data Export** under
  **Export**. The script in it reproduces the same numbers, so you (or a reviewer)
  can check the work independently.
- Swap in your own data: the same shape — datasets, transcripts, a shared
  codebook, a canvas — works for any mixed-methods study.
