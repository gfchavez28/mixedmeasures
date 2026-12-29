# Import interview and focus-group transcripts

Bring transcripts in as conversations, to code each speaker's turns and link them to their other data.

## Before you start

The app reads these, up to 50 MB each:

- *A CSV file* with one turn per row, a column for the speaker and a column for the words. Start and end times are optional.
- *A subtitle file* (VTT or SRT), such as a transcript downloaded from Zoom or Teams.

Check first:

- *Saving from Excel:* choose the type *CSV UTF-8*. With Excel's plain CSV, the app shows you a few words to check.
- *Word or PDF transcripts:* [import them as documents](import-documents.md), or copy them into a CSV file. A document does not record who is speaking.

## Steps

1. Open **Conversations**, then select **Import**.
2. Select **Select Files** and choose your transcripts. Then select **Next**.
3. Check the columns found for the speaker, the text and the times. Then select **Continue**.
4. Type a name under **Conversation Name**.
5. Check each speaker's name. To use an ID instead, type it here.
6. Check that **Facilitator** is ticked beside each interviewer. The app ticks it only for names such as *Interviewer*. Analysis leaves their turns out unless you include them.
7. Select **Import**.

## Several files at once

- All the files must use the same column layout.
- Open each file in the list to name its conversation and check its speakers.
- The same speaker name in two files means one person. Give two people different names.

## What you get

- Each turn becomes a *segment*, a piece to code.
- Each speaker becomes a *participant*, one person's entry in the project. Facilitators do not.

## If you use IDs in place of names

The ID replaces the name, in the project and its exported file.

- *Names spoken in the text* stay. Edit those turns, or the file before importing.
- *Edit a turn before you merge or split it.* The project file keeps the earlier turn too. **Unmerge** or **Rejoin** brings it back to edit, without the quotes made since.
- *To replace a name later*, change it on the **Participants** page and in any conversation, document or dataset name. Joined turns, the Participants dataset and canvas quotes follow.

## Subtitle files

Subtitles break speech into short lines. The app joins one speaker's lines in a row into a turn.

It finds a speaker when lines start with a name and a colon, such as `Maria: Thanks for coming.` If only a few lines do, tick the names under **Are any of these speakers’ names?**

*In a file without names, every turn is by "Speaker 1".* Questions start new turns.

## Correct a speaker later

1. Open the conversation.
2. Select the speaker's name on the turn.
3. Choose another speaker, or **New speaker…** to add someone.

---

Related: [Import a recording, with or without a transcript](import-a-recording.md) · [Link the same person across your data](link-people.md) · [Code a transcript or document](code-a-transcript-or-document.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example's `pi_lincoln.csv` and `pi_garfield.csv` and short subtitle files.*
