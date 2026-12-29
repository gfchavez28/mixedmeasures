# Code open-ended survey answers

When a survey asks people to answer in their own words, you can code those answers. A *code* is a short label for what an answer says. You use the same codes as for your interviews and documents.

## Before you start

The question must have the type **Open Text**. See [Import a survey or dataset](import-a-dataset.md).

## Steps

1. Open **Datasets**, then select **Code Text**.
2. Select **Select columns** and tick one or more questions.
3. Select an answer.
4. Select a code in the **Codes** panel. The code appears beside the answer.

You can also code several answers at once, use the keyboard, save quotes, and write notes and memos. These work as they do when you [code a transcript or document](code-a-transcript-or-document.md). A quote is always the whole answer.

## Read by question, or by person

**By Text** and **By Record** show the same answers in two ways. You can switch at any time.

**By Text** lists everyone's answers to one question. Use it to compare answers and code them alike.

![By Text. Four people's answers to Observer_Notes are listed one below the other, with the codes beside each answer.](code-survey-answers-by-text.png)

**By Record** shows one person at a time. A *record* is one row of the dataset, usually one person's answers. The rest of their row is beside the text. Use it when an answer makes more sense next to the others, such as a comment beside a low score.

![By Record. One answer is on the left. Beside it are the same record's other values, such as the school, a score of 76 and 36 training hours.](code-survey-answers-by-record.png)

In **By Text**, three buttons can add some of that detail to every answer. They start switched off.

- **Demographics** shows variables such as age group.
- **Other texts** shows the person's answers to your other open questions.
- **Responses** shows their choices, numbers and ratings.

**Randomize** shuffles the answers, so you do not always read the same people first.

## Answers that say nothing

Some people type "N/A" or "None" in place of an answer. The app counts these as *no response*, like a blank. They are left out of the list, the counts and every text analysis.

![The list of questions is open. Observer_Notes has 36 of 48 responded. Below it, What counts as no response lists seven entries, such as N/A, None and a dash.](code-survey-answers-no-response.png)

Here, *36/48 responded* means that 36 of the 48 records hold a real answer. To change what counts:

1. Select the button that shows the question's name.
2. Select **What counts as no response**.
3. Select ✕ on an entry to remove it, or type a new one and select **Add**.

The list applies to every open question in the project. To see the answers it leaves out, turn off **Hide empty**. Blank ones are never shown.

## When you have finished

Select the progress button at the top, such as *6/36 texts coded*. Then select **Mark as fully coded**. Each question has its own mark.

From then on, a code you did not use counts as "not applied", not as "not read yet".

## See how the codes differ between groups

Select **Cross-Analysis**, then choose a variable under **Cross-tabulation**. A table shows how often each code was applied in each group.

---

Related: [Build a codebook](build-a-codebook.md) · [Compare people by the codes applied to them](compare-people-by-codes.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example's Implementation Fidelity dataset.*
