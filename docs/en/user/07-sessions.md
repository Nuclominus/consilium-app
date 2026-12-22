# 7. Sessions and the sidebar

[← Contents](README.md) · [Українська](../../uk/user/07-sessions.md)

## The sidebar

<img src="img/sidebar.webp" width="250" alt="The sidebar: new question, search, recent chats and spaces">

- **Spaces** with their chats: the three latest each, the rest under "Show all". Chats without a space are under "Recent". A space that has chats folds and unfolds with the arrow left of its name; a folded space shows how many chats it holds, and the chat you have open stays visible. The sidebar remembers which spaces are folded.
- **"What if" branches** sit under the chat they came from, with a green mark and the line "Branch from round 2". Branches start folded: their number shows to the right of the chat's name, and the branch you have open stays visible. The arrow left of the name unfolds and folds them, and the sidebar remembers it. More in ["Report"](06-report.md#a-what-if-branch).
- **Session search** by name.
- **Subscription limits:** how much of the 5-hour and weekly limits of Claude, Gemini and GPT is used.
- **Agent settings**, language, theme and the app version.

You can change the sidebar's width by dragging its edge (up to a quarter of the window). A double click restores the default width. The sidebar can also be collapsed into a narrow strip of icons.

## Session actions

The session menu (three dots or a right click) lets you:

- **pin to top;**
- **rename.** The moderator writes a short name first;
- **move to a space.** Only the chat in the sidebar moves, the session's report and context stay the same;
- **ask a new question with this report** as context;
- **download the report** in Markdown;
- **delete.** The session folder goes to the Trash, where you can restore it from.

You can pin, rename or move a session once its consilium has finished.

<img src="img/session-menu.webp" width="420" alt="The session menu: pin, rename, move, new question with this report, download, delete">

## Where sessions are stored

Each consilium is a separate folder inside the sessions folder (`~/Documents/Consilium` by default). It holds the report `report.md`, the transcript `transcript.json`, copies of the materials and the research dossiers. Menu **File › Show sessions folder in Finder** opens it.

> **Under the hood.** Claude's limits are updated only from your consilia's data, with no extra requests. So after idle time the limit window shows 0%, and the tooltip says what time the data is from. Consilium reads Gemini's and GPT's limits from their CLIs.
