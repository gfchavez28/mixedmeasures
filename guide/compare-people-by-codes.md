# Compare people by the codes applied to them

Find out whether people who talked about something also score differently. This page follows one question through the example project: *do teachers who describe a positive student response also follow the program more closely?*

## What the app compares

The example holds two things about the same teachers:

- *What they said.* In focus groups, some of their turns were given the *code* (a short label) *Positive student response*.
- *A score.* An observer gave each teacher a *Fidelity_Score* from 0 to 100, for how closely they follow the program.

The app looks at everything a teacher said. If the code is there at least once, the teacher counts as **Applied**:

| Teacher | Turns with the code | Group | Fidelity_Score |
|---|---|---|---|
| Lisa | 2 | **Applied** | 86 |
| Jennifer | 1 | **Applied** | 74 |
| Michael | 0 | **Not applied** | 78 |

Then it compares the scores of the two groups.

## Before you start

- Link each score to the person who spoke. See [Link the same person across your data](link-people.md).
- If other people code this project too, the command is greyed out while their coding is hidden. Select **Colleagues hidden**, then **Reveal**. See [Add coders, and code blind](add-coders.md).

## Step 1: Choose the code

1. Open **Analysis**, then **Codebook**, and select the code.
2. Select **Analyze**, then **Compare scores by this code**.

![The panel for the code Positive student response. Its Analyze menu is open, with View all 20 segments and Compare scores by this code.](compare-people-analyze.png)

## Step 2: Say what you have finished coding

1. Tick each source you have finished, or select **Tick all**.
2. Select **Continue**.

![The question, with all twelve conversations ticked. Below the list, 30 of 30 participants are filled in.](compare-people-finished.png)

The app asks because it cannot tell "did not say it" from "not read yet". See [When a person counts as "not applied"](fully-coded.md).

The example has 30 people: 22 teachers, and 8 principals with an interview each. Everything is ticked, so all 30 have a value.

## Step 3: Choose a score

Select a score, here *Fidelity_Score*.

![The list of scores. Implementation Fidelity has 12 Applied and 10 Not applied. School Profiles has 5 and 3. Participants has 17 and 13.](compare-people-scores.png)

Each dataset shows the people it can compare. *Implementation Fidelity* is about teachers only, so its groups are 12 and 10: the 22 teachers. The 8 principals are in *School Profiles*.

## Step 4: Read the result

![The comparison of Fidelity_Score. The Applied group has n 12 and a mean of 65.50. The Not applied group has n 10 and a mean of 55.30. The difference is 10.20, p is .232 and d is 0.52.](compare-people-result.png)

- The 12 teachers who described a positive response average 65.50 (**M**). The other 10 average 55.30.
- The difference (**Δ**) is 10.20 points.
- The *p* value is .232. That is above .05, so there is no star.

So these teachers do score higher on average. But with 22 people, a difference this large could be chance.

The line below the table says that 26 of 48 records are left out. The survey observed 24 teachers twice, which makes 48 records. Only one record for each of the 22 focus-group teachers is linked to a person.

[Compare groups](compare-groups.md) explains the other columns.

If your coding changes later, the result says **Out of date**. Select **Refresh the participant table** to work it out again.

---

Related: [Use codes as variables](use-codes-as-variables.md) · [Build a joint display](build-a-joint-display.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
