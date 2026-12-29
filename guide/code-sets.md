# Treat a group of codes as one variable

Some codes are answers to the same question. The stance of a *segment* (a turn, a paragraph or a survey answer) might be *Enthusiasm* or *Skepticism*, but not both. A *code set* holds codes like these. The *coder*, the person applying codes, can choose only one of them for each segment.

The set then works like a survey question with fixed choices. The app can tell you how well coders agree on the choice as a whole, as well as on each code.

## Before you start

Create the codes first. See [Build a codebook](build-a-codebook.md).

## Steps

1. Open **Analysis**, then **Codebook**.
2. Select **Sets**.
3. Type a name under **New code set**, such as *Stance*. Then select **Create**.
4. Select **Add a value** and choose a code. The *values* are the choices in the set.
5. Repeat step 4 for each code. A set needs at least two.

![The Code sets panel, open under the Sets button. The set Stance has two values, Enthusiasm / buy-in and Skepticism, then Add a value and a box to tick.](code-sets-panel.png)

A code can belong to one set only. Deleting a set keeps its codes and their codings.

## Decide what a blank means

The box **Every passage must take one of these values** changes how the app reads a segment where the coder chose nothing. (Here the app calls a segment a *passage*.)

| Box | What a blank means |
|---|---|
| Not ticked | the coder decided that none of the values fit |
| Ticked | the coder has not decided yet; the blank is missing data |

Agreement depends on this choice. If the box is not ticked, two coders who both left a segment blank agree about it.

## Code with a set

1. Open a conversation or document and select a segment. The set appears at the top of the **Codes** panel.
2. Select a value.

![A turn is selected. At the top of the Codes panel, the set Stance shows its two values and None. Skepticism is chosen, and it is also beside the turn.](code-sets-choice.png)

Selecting another value replaces the first. To clear your choice, select **None**. If the box above is ticked, that button says **Clear**.

## See how well coders agree

1. Open **Analysis**, then **Qualitative**.
2. Select the **Reliability** tab.
3. Scroll down to **Variable agreement**. It has one row for each set.
4. Below the table, select the line that begins *Where Stance disagreed*. It opens a second table.

![Variable agreement. Stance has 94% agreement and an alpha of 0.76. The table below it compares Dana's choices, in rows, with Sam's, in columns.](code-sets-agreement.png)

The second table counts each pair of choices. In the row *Skepticism*, both coders chose it for two segments. For two more, Dana chose it and Sam chose nothing.

*Krippendorff's α (alpha)* compares agreement with what chance alone would give. [Check how well coders agree](check-coder-agreement.md) explains how to read it.

## If a segment already has two values

This can happen when you make a set from codes that are already in use. The app does not choose for you. It leaves that segment out of the agreement figure, and says so when you select it.

![The same turn before a choice was made. A message under the set says that this turn has two values of Stance, and to choose one.](code-sets-two-values.png)

Select the value you mean. The other one is removed.

---

Related: [Code a transcript or document](code-a-transcript-or-document.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with a set of two codes in the example project.*
