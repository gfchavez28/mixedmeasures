# Import a survey or dataset

Bring survey results or other tables of data into a project. The app reads CSV, Excel (.xlsx) and SPSS (.sav) files of up to 50 MB each.

## Before you start

- Put one *record* on each row, usually for one person. Put one question or measure in each column.
- Put the column names in the first row. Qualtrics and SurveyMonkey files have more heading rows under it. The app leaves those out, and says so.
- If the people in this file also appear in your interviews, include an ID column. The app uses it to link each record to the right person.

## Steps

1. Open **Datasets** in the top bar, then select **Import**.
2. Select **Select Files** and choose your file. Then select **Next**.
3. Check the type of each column. The app suggests a type. To change it, use the list beside the column name.
4. To leave a column out, tick its box under **Skip Columns**.
5. Look under **Participant Linking**. If the app finds an ID column, the box to link records is ticked for you. If this part is missing, set your ID column's type to **Identifier**.
6. Type a name under **Dataset Name**.
7. Select **Import Dataset**.
8. Read the results. They show how many records came in, which values count as missing, and how many records were linked to people.

## Column types

| Type | Use it for |
|---|---|
| **Numeric** | numbers you can average, such as a score or hours |
| **Ordinal** | ordered categories, such as a rating from 1 to 5 |
| **Nominal** | categories with no order, such as a school name |
| **Binary** | two values, such as yes and no |
| **Open Text** | written answers you may want to code |
| **Identifier** | an ID that links a record to a person |
| **Percentage** | percentages, such as 45 or 45% (the % sign is dropped, so 45% reads as 45) |
| **Demographic** | facts that describe a person, such as gender or age group |
| **Multi-Select** | answers to a check-all-that-apply question |

## How linking works

A *participant* is one person's entry in the project. It joins their survey answers to their interviews.

- An ID that matches an existing participant links to that person.
- A new ID creates a new participant.
- A record with a blank, N/A or repeated ID stays unlinked. The results say how many.

## Missing values

Blank cells and values such as N/A count as missing. The app leaves them out of every analysis. You can review them on the **Data Quality** tab.

## What to do next

- Find your new dataset in the **Datasets** list, and [check its records](check-records.md).
- Check the people it linked on the **Participants** page.
- Code written answers with **Code Text**.

You can import several files at once. Each one becomes its own dataset.

---

Related: [Link the same person across your data](link-people.md) · [Describe your variables](describe-variables.md) · [Code open-ended survey answers](code-survey-answers.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example's `fidelity_checklist.csv` and a survey export.*
