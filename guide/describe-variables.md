# Describe your variables

Look at each *variable* on its own before you compare anything. A variable is one column of a dataset, such as a question or a score. Each *record*, one row of the dataset, holds a *value* in it, such as 72 or *Brookside*. You can see how many records have a value, the average, the spread, and how the values fall.

## Before you start

Import a survey or dataset. See [Import a survey or dataset](import-a-dataset.md).

## Steps

1. Open **Analysis**, then **Quantitative**.
2. Stay on the **Descriptives** tab.
3. Under **Variables**, open a dataset and tick one or more variables.
4. Choose what to work out in **Metric type**. **Frequency Distribution** counts each value. **Mean** averages numbers.
5. Choose a view in the row above the chart, such as **Histogram**, **Summary Table** or **Frequency Table**.

![The Descriptives tab. On the left, Metric type is set to Mean and the dataset's variables are listed, with Post_Score and Math_Anxiety ticked. On the right, a summary table has one row for each.](describe-variables-summary.png)

Some views need more than one variable, or only one. A view that cannot show your choice is greyed out. Point at it: for some views, the app says what to change.

## What the views show

- **Summary Table** gives each variable's **n**, **Mean**, **SD**, **SE**, **Min**, **Max** and **Median**. Here *n* is the number of records with a value. A missing value is not counted.
- **Frequency Table** lists each value with its **Count**. **Percent** also counts what the app treats as missing, such as *N/A* or a value you exclude. **Valid %** leaves those out. Neither counts an empty cell. The last two columns add up as you go down the list.
- **Histogram** shows how one numeric variable spreads out. The note under it says how wide each bar is.

In the example project, **Post_Score** has an *n* of 110. Ten of the 120 students have no post-test score.

## See each group apart

**Group by** is in **Chart Options**, below the list of variables.

1. Choose **Summary Table**. A histogram cannot be split into groups.
2. Open **Chart Options**. Scroll down the left side if you cannot see it.
3. Choose a variable in **Group by**, such as a school.

The summary table then has one row for each group.

![The left side of the Descriptives tab. Below the list of variables is Chart Options, open, with Group by set to School. Below it, Hide groups lists the schools, and Exclude values lists every value of Post_Score, each with a box to tick.](describe-variables-chart-options.png)

## Leave a value out

1. Set **Metric type** to **Frequency Distribution**, then choose **Frequency Table**.
2. Open **Chart Options**.
3. Under **Exclude values**, tick the value.

The app then counts that value as missing. In the example, two students' school is spelled *Frankin*. Exclude it, and the frequency table moves those two to **Missing**. You cannot change an imported value in the table. [Check the records in a dataset](check-records.md) shows how to correct it.

![Exclude values with Frankin ticked. Beside it, the frequency table no longer lists Frankin; a Missing row counts the two records.](describe-variables-exclude.png)

## Check what is missing

The **Data Quality** tab shows what is missing in the variables you tick. It also shows whether the gaps follow a pattern.

---

Related: [Make and save charts](make-charts.md) · [Compare groups](compare-groups.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
