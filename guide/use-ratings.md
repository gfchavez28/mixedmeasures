# Use ratings in your analysis

A *rating* is a number that says how strongly a code applies to a segment. To give ratings, see [Rate how strongly a code applies](rate-a-code.md).

This page follows *Training adequacy* in the example project, with a scale from 1 to 3. Dana Okafor gave 30 ratings and Sam Reyes gave 9.

## Before you start

- Show your colleagues' coding. While it is hidden, so are the scores. See [Add coders, and code blind](add-coders.md).
- Link each speaker to a person. See [Link the same person across your data](link-people.md).

## Give each person a score

1. Open **Datasets** and select **Add participant table**. The *participant table* is a dataset that the app fills in, with one record for each person. If you have one already, open it and select **Refresh**.
2. Find the two variables for your code. *Training adequacy (score)* is the average rating of the person's segments. *Training adequacy (rated passages)* is how many segments are in that average.

Here, 23 of the 30 people have a score. These five show how the app works it out:

| Person | Segments with the code | Score | Rated |
|---|---|---|---|
| Joshua | three, each rated 1 | 1 | 3 |
| Robert | one rated 3, one unrated | 3 | 1 |
| Patricia | one: Dana gave it 1, Sam gave it 2 | 1.5 | 1 |
| Daniel | one, unrated | blank | blank |
| Brian | one: Dana rated it 1, Sam did not apply the code | blank | blank |

- *An unrated segment* is left out, not counted as zero.
- *When coders give different ratings*, the app takes the middle, here 1.5.
- *When coders do not agree that the code applies*, the segment is left out.

Seven people have no score: Daniel, Brian, and five whose segments never got the code.

You can chart a score like any other number. If a rating changes later, the table says **out of date** until you select **Refresh**.

## Check that coders rate alike

1. Open **Analysis**, then **Qualitative**, and select the **Reliability** tab.
2. Scroll down to **Rating agreement**.

![The Rating agreement table. Training adequacy has the scale 1 to 3, 9 units, 19 of 21 rated, a mean difference of 0.11 and an α of 0.94, marked too few to judge.](use-ratings-agreement.png)

In the two focus groups that both coded, Dana applied the code 10 times and Sam 11. Of those 21, 19 have a rating.

- **Units** is the 9 segments that both of them rated. That accounts for 18 ratings; the other is Dana's for Brian.
- **Mean difference** is how far apart they are on average. They agree on eight, and are one apart on Patricia's. One divided by nine is 0.11.
- *Krippendorff's α (alpha)* compares their agreement with chance, where 1 is perfect. Here it is 0.94, but nine segments are **too few to judge**. The app needs 18. [Check how well coders agree](check-coder-agreement.md) explains the range in brackets.

## Find ratings in other places

- *In a joint display*, the line marked **Rated** is each group's average score.
- **Full Export (Excel)** has a *Ratings* sheet, with one row for each rating.
- **Coded Segments (CSV, long)** has a *Rating* column, blank if unrated.

---

Related: [Build a joint display](build-a-joint-display.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
