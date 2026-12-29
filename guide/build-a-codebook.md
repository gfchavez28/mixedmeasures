# Build a codebook

A *code* is a short label you give to a segment, such as *Training adequacy*. A *segment* is a turn in a transcript, a paragraph in a document, or one survey answer. Your *codebook* is the list of all your codes. You can build it before you start, or add codes as you read.

## Steps

1. Open **Analysis**, then **Codebook**.
2. Select **Category** and type a name. A *category* is a group of related codes.
3. Select **Create**.
4. Select **Code** and type a name.
5. Under **Description (optional)**, write what the code covers.
6. Choose a category from the list. Then select **Create**.

![The Codebook page. The buttons for a new code and a new category are at the top. Below, each category is a box on the left, joined by lines to its codes.](build-a-codebook-page.png)

A category can sit inside another one, up to four levels deep.

When you import your first conversation, the app adds two codes of its own. **Unsubstantive/Artifact** is for a segment with nothing to code. **Unclear** is for one that needs a second look.

## Change a code

Select a code to open its details. There you can:

- select ![](icons/pencil.svg) **Rename code** to change its name, everywhere it is used
- select the description to edit it
- select **Move to category…** to put the code in another group
- select **Active** to switch off a code you no longer use
- select **Delete code…**, if nothing uses the code

A code that is switched off leaves the list, but its codings are kept. To see it again, tick **Inactive** at the top of the page.

You can only delete a code that nothing uses. If a segment has it, **Delete code…** is not shown. If a memo, code set or saved chart uses it, the app says so.

You can also delete a category. Its codes stay, without a category.

## Merge codes that mean the same thing

1. Hold <kbd>Ctrl</kbd> (on a Mac, <kbd>⌘</kbd>) and select each code.
2. Select **Merge** in the bar that appears.
3. Choose the code to keep.

> [!WARNING]
> Codings that move to the code you keep cannot be moved back. Undo brings the other code back, but without its codings.

4. Select **Merge**.

## Use the codebook in another project

1. Select ![](icons/book.svg) **Export codebook (.mmcodebook)**. The file is saved to your computer.
2. Open the other project's codebook.
3. Select ![](icons/import.svg) **Import codebook** and choose the file.

A code that is already there, with the same name and category, is skipped.

The import also reads the *REFI-QDA* codebook format (.qdc). Other coding programs, such as NVivo, ATLAS.ti and MAXQDA, use it to share codes.

## When several people will code

Select **Freeze** once your team has agreed on the codes. The button then says **Frozen**. The app warns anyone who adds, renames or deletes a code after that, but it does not stop them. Select the button again to unfreeze.

---

Related: [Code a transcript or document](code-a-transcript-or-document.md) · [Rate how strongly a code applies](rate-a-code.md) · [Treat a group of codes as one variable](code-sets.md) · [Add coders, and code blind](add-coders.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project and a new one.*
