# 7. Sessions and the sidebar

[← Contents](README.md) · [Українська](../../uk/user/07-sessions.md)

## The sidebar

<img src="img/sidebar.webp" width="250" alt="The sidebar: new question, search, recent chats and spaces">

- **Spaces** with their chats: the three latest each, the rest under "Show all". Chats without a space are under "Recent". A space that has chats folds and unfolds with the arrow left of its name; a folded space shows how many chats it holds, and the chat you have open stays visible. The sidebar remembers which spaces are folded.
- **"What if" branches** sit under the chat they came from, with a green mark and the line "Branch from round 2", plus "new line-up" if the participants differ. Branches start folded: their number shows to the right of the chat's name, and the branch you have open stays visible. The arrow left of the name unfolds and folds them, and the sidebar remembers it. More in ["Report"](06-report.md#a-what-if-branch).
- **Recurring:** questions that [repeat on a schedule](#a-consilium-on-a-schedule). Each series takes one row with its number of runs, and the runs themselves open on its page.
- **Search** under the "New question" button opens [search in reports](#search-in-reports).
- **Decisions:** [what you decided after the reports](10-decisions.md). The number shows how many it is time to check.
- **Settings** open in [a window of their own](11-settings.md). The three rings next to the button show how much of the Claude, Gemini and GPT limits is used.

You can change the sidebar's width by dragging its edge (up to a quarter of the window). A double click restores the default width. The sidebar can also be collapsed into a narrow strip of icons. The width and the collapsed state are kept after a restart.

## One step back

When one page leads to another, a button with an arrow appears at the top left. On it, or in its tooltip, is the name of the page you came from: a panel, the search, a decision, a series. It takes you one step back to the same place, with the same scroll position and selection. On a Mac ⌘[ does the same, and ⌘] goes forward again. The tabs of one session do not count as steps, so Back leaves the session at once. Switching between sessions is not a step either: however many reports you look through in a row, Back returns you to where you opened the first one, usually the main screen with the question box. The main screen is the starting point, so it has no Back button.

## Search in reports

Press **Search** in the sidebar and type a word or a phrase, at least two characters. Consilium looks through all your sessions: questions and titles, the moderator's conclusions, the participants' positions, disputes and sources. If you type several words, it finds the places that have all of them.

<img src="img/search.webp" width="640" alt="Search in reports: the field, the filters by section, the found sessions and a preview with the matches marked">

- **The filters** under the field show how many matches there are in each section, and keep only the one you pick.
- **The cards** on the left are the sessions found, newest first. Each shows the first match and how many more there are.
- **The preview** on the right shows the short answer and the matches of the picked session by section. Click any match to open the report at that place.
- **Open at this place** opens the report at the first match. All matches in the report are marked.
- **Ask about this** opens the same place and the question box for the participant whose position was found, or for the moderator. More in ["Report"](06-report.md#ask-a-participant).

The Back button returns you from the report to the same search. If a common word is found in more than 100 sessions, you see the 100 newest ones; add one more word to narrow the search.

> **Under the hood.** The search runs on your computer and uses no limits. It covers what the report shows, not the full answers in the chat. The first search after the app starts reads all the sessions, so it may take a little longer.

## Session actions

The session menu (three dots or a right click in the sidebar, or three dots at the top of the session) lets you:

- **pin to top;**
- **rename.** The moderator writes a short name first;
- **move to a space.** Only the chat in the sidebar moves, the session's report and context stay the same;
- **ask a new question with this report** as context;
- **repeat on a schedule:** this report becomes the first in the series;
- **download the report** in Markdown;
- **delete.** The session folder goes to the Trash, where you can restore it from.

You can pin, rename or move a session once its consilium has finished.

## A consilium on a schedule

You can ask one question regularly: daily, weekly or monthly. Each run is a new consilium with the same participants, and Consilium shows what changed since the previous report.

**How to start.** There are two ways:

- **a new question:** press **+** next to the box and choose "Repeat on a schedule…". A label with the schedule appears above the question. The first run starts right after you send it. Changed your mind? Press × on the label, and the question is an ordinary one again;
- **a finished report:** choose "Repeat on a schedule…" in the session menu. This report becomes the first in the series.

<img src="img/schedule.webp" width="560" alt="Choosing a schedule: daily, weekly or monthly, the day, the time and what to do when the limit is short">

**The series page** opens from the "Recurring" group in the sidebar. At the top are all runs with the date (and the time, if there are several in one day), the average confidence and the number of changes. While a run is under way, its card shows the progress in percent, the stage (Deep Research, first answers, critique round, report) and how many participants have answered. The percent counts finished turns, not time, so it may move unevenly. Below, for the run you picked:

- **the short answer** of the moderator;
- **what changed** since the previous report: the moderator's sentence and a list of points, grouped into conclusions, disputes and open questions. **+** marks a new point, **−** one that is gone. Click a line with an arrow to read the arguments of each side and the moderator's assessment. The buttons above the list keep only the new points, the ones that are gone or the ones still there;
- buttons that open the **full report** and the **positions map**.

<img src="img/series.webp" width="640" alt="The series page: the runs, the short answer and the list of changes since the previous report">

**Change or end it.** Press the button with the schedule on the series page. There you can change the schedule, run the consilium now, pause the series or end the repeats. All reports stay.

**If the limit is short.** When over 50% of the 5-hour limit of an agent it needs is used, the run waits for the limit to reset. If you turn this checkbox off in the schedule, such a run is skipped.

**If Consilium is closed.** The schedule works while the app is open or in the background. A missed run starts when you open Consilium, with a note about it. Several missed runs make one. To miss nothing, turn on "Open at login" in **Settings › General**. Then, while there are active series, Consilium starts without a window after you log in and keeps working when you close the window. To quit completely, choose **Consilium › Quit** (⌘Q).

When a new report is ready, a notification arrives and opens the series page.

> **Under the hood.** Each run is a separate session. Files are read again from their original places, links are downloaded again, and the participants get the previous report as context. From a space come the same files you approved the first time, as they are now. If you remove the space, its files are no longer read. Consilium works out the list of changes itself by comparing the titles of the points in the two reports, so this uses no limits. If a run cannot start or no participant answers (for example, there is no network right after the computer wakes up), Consilium tries three times, 10 minutes apart. Each try stays in the series as a run without a summary, and after the third one a notification arrives. Files uploaded with the question of a series are also copied next to the schedules, in `~/.config/consilium/schedules.json.files`, so you can delete any run of the series without breaking the next ones.

## Where sessions are stored

Each consilium is a separate folder inside the sessions folder (`~/Documents/Consilium` by default). It holds the report `report.md`, the transcript `transcript.json`, copies of the materials and the research dossiers. Menu **File › Show sessions folder in Finder** opens it.

> **Under the hood.** Claude's limits are updated only from your consilia's data, with no extra requests. So after idle time the limit window shows 0%, and the tooltip says what time the data is from. Consilium reads Gemini's and GPT's limits from their CLIs.
