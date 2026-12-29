# Link the same person across your data

A *participant* is one person's entry in the project. It joins their interview turns, their survey answers and any document about them. You can then compare what people said with how they answered.

## What the app links for you

- *Transcripts:* each speaker becomes a participant, except facilitators. Their name becomes their ID.
- *Datasets:* the app compares the ID column with the IDs of your participants. The same ID links to the same person. A new ID makes a new participant.

IDs must match exactly. "Maria Lopez" and "maria lopez" are two different people. Spaces before or after an ID do not matter.

The app may tick your ID column under **Skip Columns** when you import a dataset. If it does, untick it and set its type to **Identifier**.

## Check your links

Open **Participants**. The **Linked to** column shows each person's conversations, datasets and documents. Select a person to [see everything about them](one-person.md).

## Link one record by hand

A *record* is one row of a dataset, usually for one person.

1. Open **Participants** and select the person.
2. Under **Records**, choose a dataset from **+ Link to dataset...**
3. Search for the record and select it.

A person can have one record in each dataset.

## Link a whole dataset after import

1. Open the dataset.
2. Select the heading of the ID column.
3. Check that its type is *identifier*. Then select **Link rows to participants**.
4. Read how many people will be linked and how many are new.
5. Select the link button. You cannot undo this step in one go.

## Link a document

1. Open **Documents** and right-click the document.
2. Select **Set subject…** and choose the person.

## When one person has two entries

This happens when the ID in a survey differs from the name in a transcript. Move the survey record to the entry you want to keep:

1. Open **Participants** and select the entry you do not want.
2. Under **Records**, select the ✕ beside the record to unlink it.
3. Select the entry you want to keep, and link the record to it.
4. Select the delete button ![](icons/bin.svg) on the row of the empty entry. Then select **Delete record**.

Two speakers from different transcripts cannot be joined this way. Give them the same name when you import.

---

Related: [Import a survey or dataset](import-a-dataset.md) · [Import interview and focus-group transcripts](import-transcripts.md) · [Compare people by the codes applied to them](compare-people-by-codes.md) · [Withdraw a participant](withdraw-a-participant.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project and a small staff list.*
