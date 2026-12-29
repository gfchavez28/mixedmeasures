# Import documents (Word, PDF)

Bring in reports, field notes, policies or other writing, so you can code it beside your interviews. The app reads Word (.docx), PDF and plain text (.txt) files of up to 50 MB each.

## Before you start

- The app reads PDFs whose text you can select. It cannot read a scanned page, which is a picture. Run text recognition (OCR) on it first, in another program.
- A PDF can have up to 500 pages and no password.
- A document does not keep track of who is speaking. For a transcript, see [Import interview and focus-group transcripts](import-transcripts.md).

## Steps

1. Open **Documents**, then select **Import**.
2. Select **Select Files** and choose up to 50 files. Then select **Next**.
3. Under **Segmentation**, choose how to split the documents into *segments*, the pieces you will give codes to.
4. Look at the preview. It shows how the first document will be split and what will be left out of it.
5. Check each name under **Document Names**.
6. Select the import button at the bottom of the page.
7. Read the results. They list anything left out of each document.

Your choice in step 3 applies to every file in the import. For a different split, import that file on its own.

## Ways to split a document

| Choice | What becomes one segment |
|---|---|
| **By Paragraph** | each paragraph; best for most documents |
| **By Sentence** | each sentence; best for close, detailed coding |
| **By Section** | everything between two headings; best for structured reports |
| **By Page** | each page of a PDF; best when its paragraphs are not found well |
| **By Blank Line** | each paragraph, also split wherever it holds an empty line |

A file with no headings, or with no pages (Word and text), is split by paragraph instead.

## What is left out of a Word file

Only the main text comes in. These do not:

- tables
- comments
- footnotes and endnotes
- headers and footers
- equations
- other documents embedded in the file

The app counts what it left out and tells you. To code any of it, move it into the main text and import again. Convert a table to text first.

If the file has tracked changes, the app reads it as if all of them were accepted.

## If the file holds names

The project keeps the file you imported as it was, and so does a project file you export. To keep a name out of both, take it out of the file before you import it.

## If the document is about one person

You can link a document to a participant, such as a case file or a diary.

1. Open **Documents** and right-click the document.
2. Select **Set subject…**
3. Choose the person.

See [Link the same person across your data](link-people.md).

---

Related: [Code a transcript or document](code-a-transcript-or-document.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example's `district_curriculum_report.docx` and `trailhead_implementation_guide.txt`, a short PDF, and a Word file with a table, a comment and a header.*
