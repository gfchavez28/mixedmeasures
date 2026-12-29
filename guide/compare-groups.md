# Compare groups

Find out whether a score differs between groups, such as schools or genders. The app runs a test for each variable you tick. When you test several at once, it adjusts the results for that.

## Before you start

You need a numeric variable to compare and a variable that forms the groups. See [Describe your variables](describe-variables.md) to check them first.

## Steps

1. Open **Analysis**, then **Quantitative**.
2. Select the **Relationships & Comparisons** tab, then **Comparisons**.
3. Under **Variables**, tick the variables to compare.
4. Choose the variable that forms the groups in **Compare By**.
5. Leave **Test Type** on **Auto (t-test / ANOVA)**. It picks the test from how many groups there are. For values on an ordered scale, such as 1 to 5, or scores far from a bell curve, tick **Use non-parametric test**.

![A comparison of three variables by school. The table shows each variable's test, its p and adjusted p, and each school's n, mean and standard deviation; it scrolls sideways for the last schools. Notes below the table say how p was adjusted and which groupings were tried.](compare-groups-table.png)

## What the table shows

Each row is one variable. **F/t** is the test result. The **p** column is that test's own p value. The **adjusted p** column allows for the other variables in the list, and the stars read it. The next column is the *effect size*, such as **ω²**: how large the difference is, not only whether there is one. Each group then has its **n**, mean (**M**) and standard deviation (**SD**).

After an ANOVA, **Tukey HSD post-hoc** under a variable shows which pairs of groups differ. Select it to close the list. Its p values allow for that variable's pairs only.

A group with a single value is listed but left out of the tests, and the table says so.

## Why the app adjusts p

Each test carries a small chance of a false alarm. Test many variables, and those chances add up. The app adjusts each p with Holm's (1979) method. With one star at .05, the chance of any false alarm in the whole list then stays at 5%. The note under the table names the method and how many variables it counted.

To turn this off, open **Annotations** and choose **None** in **Correction**. The note then says that p is not corrected.

Trying several groupings carries the same risk. The note **In this visit you have compared** lists every grouping you have tried in this visit.

## Other views

The row above the table offers **Dumbbell**, **Grouped**, **Box Plot** and **Q–Q Plot**. **CSV** saves the table as a file.

## References

Holm, S. (1979). A simple sequentially rejective multiple test procedure. *Scandinavian Journal of Statistics, 6*(2), 65–70.

---

Related: [Make and save charts](make-charts.md) · [Compare people by the codes applied to them](compare-people-by-codes.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
