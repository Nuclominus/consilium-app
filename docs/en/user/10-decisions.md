# 10. Decisions

[← Contents](README.md) · [Українська](../../uk/user/10-decisions.md)

A report gives advice, and you decide. On the "Decisions" page you can write down what you decided and what you expect, and later check whether it came true.

<img src="img/decisions.webp" width="640" alt="The Decisions page: a decision that is time to check and the list of all decisions">

## Writing a decision down

There are two ways:

- **from a report:** press **Write down a decision** under the report's text. The report is already picked;
- **from the "Decisions" page** in the sidebar: the **Write down a decision** button at the top. Pick a report from the list or leave "No report".

<img src="img/decision-form.webp" width="480" alt="A new decision: what you decided, after which report, the dates, the expectation and who objected">

In the form, fill in:

- **what you decided** and **what you expect**;
- **when you decided** and **when to check**. By default these are today and the same day next month. Type a date or pick it in the calendar that opens from the field. Press the month's name there to go to another year;
- **who objected**, if a participant did. Pick one, and Consilium fills in their final thesis from the report. You can change the text.

Under a report you see all the decisions you wrote down after it and their status. They are not part of the export.

<img src="img/decision-report.webp" width="640" alt="Decisions under a report: one is waiting to be checked, the other came true">

## When it is time to check

On the day of the check, the decision appears at the top of the page, and the number next to "Decisions" in the sidebar shows how many are waiting for you. At 9:00 a notification arrives and opens this page. If Consilium was closed, the notification comes when you open it. You get it once for each date.

Write what actually happened and choose **Came true**, **Partly** or **Did not come true**. If it is too early to tell, press **Remind me in a month**: the check moves to a month from today, and what you wrote is kept.

## The list of decisions

The buttons above the list show all decisions, only the waiting ones or only the checked ones. Click a row to see the details. There you can also **change** a decision (including correcting or taking back the verdict) or **delete** it. A deleted decision cannot be restored.

If you delete a report, the decision stays, with the report's name and the note "(deleted)".

> **Under the hood.** Decisions are stored in `~/.config/consilium/decisions.json`, apart from the sessions. No model is called for this, so it uses no limits. The reminder works while the app is open or in the background, but a decision alone does not keep it in the background. In the browser with `consilium serve` there are no notifications, only the mark in the sidebar, and the decisions are kept in the file `.decisions.json` in the sessions folder.
