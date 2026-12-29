# When a person counts as "not applied"

To [compare people by the codes applied to them](compare-people-by-codes.md), the app needs a value for each person and each code. It never guesses. Until you say that you have finished coding a person's material, that person has no value.

## Four states, not two

The *participant table*, a dataset that the app fills in, shows one of four things for each person and code:

| In the table | What it means |
|---|---|
| **Applied** | the code is on at least one of the person's segments |
| **Not applied** | you have finished their material, and the code is not there |
| **not finished** | you have not finished their material, so the app cannot tell |
| **on a joined turn** | the code is only on a turn you joined with someone else's |

![The participant table. Jennifer, Michael, Ashley, David and Maria have No under Fully coded and "not finished" under the code Positive student response. The people below them have Yes, and Applied or Not applied.](fully-coded-table.png)

A person's material is every conversation they speak in and every document linked to them. It also includes their answers to each survey question that **Code variables** includes. If you start coding a question later, open **Code variables** and select **Include** beside it. Someone who took part in two interviews has no value until you finish both.

## Why a missing code is not enough

A code can be missing because the person did not talk about it. It can also be missing because you have not read that far. If the app counted both as **Not applied**, every code would look rarer than it is.

## Why a code you have found does not count yet

You may find a code in an interview that you have not finished. That person still has no value. This looks wasteful, but counting them would make the code look too common.

Suppose 6 of 20 people talked about staff turnover. That is 30%.

- You finish 10 people and find 3 of the 6. That is 3 of 10, still 30%.
- You start on the rest, and soon find the code for the other 3. Counting them now gives 6 of 13, or 46%.

The people with the code would be counted early, and the people without it would still be waiting.

## How to say that you have finished

1. Open the conversation, the document or the survey question.
2. Near the top of the page, select the count of coded segments, such as *26/27 coded*.
3. Select **Mark as fully coded**.

![The count 26/27 coded is open. The panel asks: Have you finished coding this conversation? Below is the button Mark as fully coded.](fully-coded-mark.png)

You decide when you have finished, not the count. In a team, one coder's mark is enough.

## When the code is on a joined turn

You can join a person's turn with someone else's, such as the interviewer's question before it. The joined turn belongs to neither of them, so its code counts for no one. **Fully coded** then says **No**.

To count it, open the conversation. Select the speaker's name on the joined turn, and choose the person.

## When a mark needs another look

A mark covers the codes you had on that day. If you add a code later, the button says *1 code to check*. People have no value for that code until you look for it and select **Checked: mark again**. Their other codes keep their values.

A question's mark covers the answers it had then. You may add a record with an answer, or take a word such as "None" off the list under **What counts as no response**. The button then says *1 answer to check*. The person who gave it has no value until you read it. An answer you type into a record that was already there is not noticed, so read that one yourself.

---

Related: [Build a joint display](build-a-joint-display.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
