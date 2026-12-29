# Check the records in a dataset

Look over a dataset after you import it, before you analyze it. You can filter its records, sort them, and search them.

This page follows one example. In the example project, *Student Assessments* holds 120 students. Two of them have a school with a spelling mistake.

## Find the odd value

1. Open the dataset. Its records are on the **Data** tab.
2. Select **Filter**, then **Filter by a variable**, then *School*. Each value is listed as it was typed, with its number of records.
3. Tick *Frankin*. The app now shows 2 of the 120 records.

![The Data tab, with the filter open. It lists nine spellings of the schools' names, each with its number of records. Frankin, with 2, is ticked. Franklin has 13. The table shows the two records.](check-records-filter.png)

These two students go to *Franklin*, which has 13 others.

- Tick a second value to see the records that hold either one.
- Add another variable to see the records that match both.
- Tick **Blank** to see the records with no value.
- A variable with many numbers has **From** and **to** boxes in place of a list.

## Sort and search

- *To see the highest or lowest values,* open the menu at the right edge of a column heading. Select **Sort ascending** or **Sort descending**. Blanks always come last.
- *To find one record,* type its ID, a name or a word in **Find in these records**. The app marks the cells that hold it.

## Correct what you found

You cannot change an imported value in the table. There are two ways to correct it.

*In the file.* This is the shorter way if you have not worked with the dataset yet. Correct the file, delete the dataset, then import the file again.

*In the project.* A *rule* says what each value becomes. Its result is a new variable, and the imported one stays as it is.

1. Select the **Variables** tab, then *School*.
2. Under **New Definition**, type a name for the rule, such as *One spelling*.
3. Select **Category Group**.
4. Beside *Frankin*, type *Franklin*. A school with an empty box keeps its name.
5. Select **Create**. If the app offers to copy the rule to linked variables, select **Cancel**.
6. Select your rule, then **Create as new variable**, then **Create variable**.

The new variable has eight schools, with 15 students in each. Use it in your analyses in place of *School*.

## What this changes

Filtering, sorting and searching change only what you see in this table. Your analyses and exports always use every record. When you next open the dataset, it shows them all.

---

Related: [Import a survey or dataset](import-a-dataset.md) · [Describe your variables](describe-variables.md) · [Compare groups](compare-groups.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
