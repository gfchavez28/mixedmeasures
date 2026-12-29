# Check how well coders agree

When two or more people code the same material, you can measure how often they apply the same *codes* (short labels) to the same segments. A *segment* is one turn in a transcript, or one paragraph in a document. Do this before you rely on a code in your findings.

## Before you start

At least two coders must have coded the same conversation or document. See [Add coders, and code blind](add-coders.md).

## Steps

1. Open **Analysis**, then **Qualitative**.
2. Select the **Reliability** tab.
3. Choose what to measure in the **Reliability source** list. Pick **All sources — pooled**, or one conversation or document.
4. Read the **Overall α** at the top. Then read the table, which has one row per code.

## What the numbers mean

*Krippendorff's α (alpha)* is the main measure. It compares how often coders agree with how often they would agree by chance. A value of 1 means perfect agreement. A value of 0 means no better than chance.

The app labels each α:

- **reliable** — 0.80 or above
- **tentative** — 0.667 up to 0.80
- **unreliable** — below 0.667

These cut-offs come from Krippendorff (2004).

**% agreement** counts how often coders made the same choice. It can mislead for a code that is rarely used. In the example project, *Communication clarity* shows 98% agreement but an α of 0.00. The coders agreed mostly on where the code did not apply.

*Cohen's κ (kappa)* is a second measure that allows for chance. It is shown for comparison.

The range in brackets, such as [0.85, 0.95], is a 95% confidence interval. A wide range means there were too few segments to be sure. When the range crosses a cut-off, the number is gray instead of colored. Point at it to read why.

A code may show a dash instead of α. Point at it to read why, such as **Every value here is identical, so this cannot be computed.** Then all coders made the same choice on every segment.

Codes with a rating scale have a second table, **Rating agreement**. See [Use ratings in your analysis](use-ratings.md).

## What counts as a segment

The app compares segments spoken or written by participants. It leaves out turns by an interviewer or facilitator. A group of turns coded together counts once. The note under the overall α says how many turns were left out.

## If agreement is low

1. Open the **Reconciliation** tab. It lists the segments where coders differ, with their codes side by side.
2. Choose **All units** to see the rest.
3. Discuss the segments that differ with your team, and sharpen the code's definition in the codebook.

## What agreement does not tell you

A high α means your coders applied the codes the same way. It does not show that the codes capture what you meant them to. See [Agreement is not validity](agreement-is-not-validity.md).

## References

Krippendorff, K. (2004). *Content analysis: An introduction to its methodology* (2nd ed.). Sage.

---

Related: [Combine a colleague's copy of the project](merge-a-copy.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
