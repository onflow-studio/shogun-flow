# Design System: shogun-flow

Character: a war room at night. Black, monospaced, sharp, lit by one light running from cyan to periwinkle. The army works in the dark; the board stays still until something needs the shogun, and then exactly one thing is lit in magenta.

Tokens come from email-flow's DESIGN.md, only the ones this board uses. They live in `src/web/index.css`. No value outside this file without adding it here first.

## Color

Dark only.

- `--bg` #030507: the page
- `--surface` #0A0F12: panes, cards, rows
- `--status` #000000: the status line and the terminal
- `--surface-raised` #11202A: hover and focused rows, popovers
- `--surface-top` #172A36: modals, the command palette
- `--header` #061319 and `--header-border` #123040: the header bar
- `--border` #132631: hairlines between panes and rows
- `--text` #E6FBFF: primary text
- `--text-muted` #7FB2C2: metadata, secondary lines
- `--text-dim` #3F6674: disabled, placeholders, finished runs
- `--accent` #00E1FF: where you are: focus, the primary action, a run that is working
- `--accent-dim` #004A5A: accent at rest: badges, the selected row
- `--signal` #FF2BD6: this needs you: an open inbox card, the inbox count, a run waiting on an answer. Never focus, never a button
- `--info` #8C9EFF: what an agent says or suggests, a recommended choice, the far end of the light
- `--warning` #FFB000: red CI, a stalled run, a cap reached, dry-run mode
- `--danger` #FF4D4D: stop, discard, a failed run, anything that cannot be undone
- `--success` #00E1FF: same as accent. Merged, done

Role identity is a hue, shown as an 8px square before the role name and never as text: #39FF9E, #EDE95C, #C792EA, #A6E22E, #F5A97F, #FF9CC2, #D8C8A0, #A9B8C2, in the order roles are defined. A project takes a hue from the same list, in the order of the list of projects, as the same 8px square before its name.

## Typography

- Family: `JetBrains Mono` for everything, bundled. Fallback `ui-monospace, SFMono-Regular, Menlo, monospace`.
- Scale: 11 / 12 / 13 / 15 / 20. Rows and body at 13. Timestamps and badges at 11. Rail labels at 15. 20 only for the title of the open card or run, the title of a settings section, and for home's two numbers.
- Weights: 400 regular, 500 for what is live or unanswered, 600 for the open title. No 700.
- Tabular numbers everywhere.
- Case: lowercase everywhere. The rail's items are in sentence case (`Inbox`, `Development`, `Roles`, `Settings`) because they are places, not commands.

## Spacing

- Base unit 4px; scale 4 / 8 / 12 / 16 / 24 / 32.
- Dense. Rows are 32px on desktop, 44px on touch. 4 or 8 within a group, 16 between groups, pane padding 12.

## Shape and light

- Radii: 2px on rows, badges, inputs. 4px on popovers and the palette. Status dots are circles. Nothing larger.
- Separation is hairlines, no shadows. Elevation is a lighter surface plus a border.
- The light (the `--accent` to `--info` gradient) is used for: the rail's right edge, the open view's 2px bar, the header mark, and the progress of a working run. Setup is the one place it moves: the moving light (`--accent`, `--info` and #C792EA, sliding over 8s, `.flow-text` and `.flow-bar`) on the project's name in its title, the bar under its steps, the `Start` title and the start button. Nothing else. No other gradients on buttons, badges or text. Reduced motion holds it still.
- Focus: a 2px `--accent` bar on the row's left edge and `--surface-raised`. The left edge belongs only to focus.
- Motion: 80ms for hover and focus, 150ms for panes and the palette, easing `cubic-bezier(0.2, 0, 0, 1)`. A new inbox card glows `--signal` and fades over 1200ms. Honor `prefers-reduced-motion`.

## Layout

- A 44px header (the mark, then a breadcrumb of where you are: the view and what is open in it, `Settings / Agent`; the last crumb in `--text`, the others `--text-muted` links), a 200px rail on the left, the view, and a 32px status line across the bottom. The rail collapses to icons below 1100px. Phone: one pane at a time.
- Rail, top to bottom: Home, Inbox (with its count in `--signal` when not zero), Planning, Development (with the live runs' count), Merge, Done, History, Roles; Settings at the bottom. Until each gets its own page, Planning shows the issues (`IssuesPanel`), Development and History the runs, Merge and Done a short empty state. The old addresses `issues` and `runs` land on Planning and Development. The board opens on Home. A project being set up has only Setup at the top (current) and Settings at the bottom. A daemon that serves no repository yet opens on Add a repository, with Setup alone in the rail. `add a repository` sits quietly in `--text-dim` above Settings, at the end of the project switcher and under the overview's projects.
- Inbox is the only place anything is answered. Everywhere else a thing that needs you is a link to its card.
- More than one project: the board opens on the Overview, first in the rail. The header names the project after the mark with a switcher, before the breadcrumb (`all projects` and each project with its count in `--signal`). A project's pages live under `#/p/<owner>/<name>/...`; Inbox is every project's cards. With one project there is no overview and no switcher.
- Status line: at left the mode (`dry run` in `--warning`, `live` in `--accent`, `setting up` in `--warning` for a project never started) and how many agents are working out of the cap; at right the active keyboard hint.

## Components

- Header mark: the ninja, then `shogun-flow`. The ninja is a hood in the light with the `>_` as its eye slit (`>` in `--text`, `_` in `--accent`, blinking like a cursor) and a headband knot with two tails off the side. `Ninja` in `ui.tsx`; the favicon is the same drawing. Shared with the onflow.studio site.
- Inbox card: the question in `--text`, who asks (role square, role, issue) in `--text-muted`, then the choices as lettered buttons (`a`, `b`, `c`) with the letter in the shortcut segment. The agent's recommended choice carries an `--info` mark. Pressing the letter answers.
- Run row: one line in fixed columns: status, issue number, title, role square and role, elapsed time, PR. Status: while a run is at work, a 20px dotted orb ([thinking-orbs](https://github.com/Jakubantalik/thinking-orbs), light ink) that thinks the way its role does: `connecting` starting, `working` a builder, `searching` a reviewer, `composing` a planner, `solving` a ci-fixer, `breathing` waiting on checks; otherwise a dot: `--signal` waiting on you, `--warning` stalled, `--danger` failed, `--text-dim` ring done. The same orb opens the run panel's status line, a `working` orb sits before the status line's count while anything works, and the empty inbox shows a 64px `working` orb while the army works. Orbs are for agents at work only: never decoration.
- Run panel: the live terminal on `--status`, framed by a hairline, with reply and stop below it.
- Buttons, keycaps, toasts and the command palette follow email-flow's DESIGN.md.
- Setup: a project that was never started shows Setup in place of every page of its own but Settings (Home, Inbox, Planning, Development, Merge, Done, History, Roles), each step at its own address (`#/setup/step-1` to `step-6`; any other page of the project moves to its first open step), and the breadcrumb says `Setup / Step 3 · The agent`; the header's go live and pause buttons are hidden until it starts. One step at a time: `step N of 6` and `Set up <project>` (the slug in the moving light) at 20, then the six steps across the top as numbered circles with their names (done: filled in the step's hue with a check; current: a 2px ring and its name in the hue; failing: a `--danger` ring; ahead: `--text-dim`; a step can be picked once every one before it is behind you), and a 2px track under them filled with the moving light up to where you are. Each step takes a hue from the role palette: What it needs #39FF9E, Where issues come from #EDE95C, The agent #C792EA, Your issues #A6E22E and Your phone #F5A97F (each with a small `optional` badge); Start takes the moving light. The step's settings panel follows, its title in its hue and the server's one line under it (`--danger` when failing), sliding in over 150ms. Under it: `← back` (ghost) at left, what holds you (`finish this step to go on`) in `--text-muted`, and at bottom right `next →`, `save and next →` when the step has changes (the panel's own save is hidden: next saves), or `skip →` for an optional step with nothing done (Your issues reads `next →` once anything is queued). The first visit opens on the first step that still needs you. Your issues (`IssuesPanel` in `Issues.tsx`, reusable outside setup) reads the open issues (a `searching` orb and `reading the issues`; an error in `--danger` with `retry`): the counts as a wrapping row of bordered stat chips (open, queued to build in `--accent`, to plan in `--info`, at work, skipped, waiting; the number at 15, the label at 12 in `--text-muted`, a zero in `--text-dim`); then the findings, one row each with a dot (`--warning` for a skip label, no done when, too large; `--text-muted` for nothing ready), the line, `N issues ▾` to show their refs, and at right what fixes it: `skip “blocked”` adds the label to `tracker.skipLabels`, `plan these` confirms in place (`confirm: plan 5 issues`, primary, beside a line saying the planner runs on each once the project is live) and queues them to plan; then the list under a row of joined filters (`all`, `open`, `queued`, `skipped`, `flagged`, each with its count; counts hidden on a phone) and `select all shown`: rows of 36px with a checkbox, the ref in `--text-muted`, the title verbatim and truncated, flags as small badges (`no done when` and `large` in `--warning`, `parent` muted), the state as a badge (`ready` `--accent`, `plan` `--info`, `working` filled `--accent-dim`, `review` dim `--info`, `skipped` dim and struck through, open none) and what it waits for in `--text-dim`; working, review and skipped rows are dimmed and cannot be picked, a picked row takes the focus bar. On a phone a row stacks: ref and title, then its badges. The list scrolls inside the panel on desktop. With one picked or more, a bar on `--bg` sticks to the panel's foot above the pinned nav: `N selected`, a hint (`2 have no done when: better planned first`), `clear`, `plan first` and `queue to build` (primary). Every action reads the issues again and refreshes the setup. Start: a 64px `breathing` orb (`connecting` while it starts) beside what starting now does in plain words (`starting now picks up #3 and #7 and plans #9; 2 more wait in the queue`, or that nothing is ready yet and which label makes it start) and a tag per step done in its hue; at bottom right a 40px start button filled with the moving light, which takes the project live and opens Home. While something blocks, one row per blocker with a button back to its step, and the button stays dim. Settings, What it needs, ends with `run setup again` for a started project, confirmed in place (`confirm: back to setup` in danger, `cancel`).
- Add a repository (`#/add`, machine-wide, the breadcrumb `Setup / Repository`): the step before setup, in its language: `before setup`, `Add a repository` at 20 with `repository` in the moving light, and one line on what follows. The owner is a row of chips (the account first, marked `you`, then its organizations; wrapping; a list past six), the selected one in `--accent-dim`, the last choice remembered in the browser. Its repositories, newest push first, sit in one bordered pane under a filter: rows of 36px with hairlines, the slug verbatim and a `private` badge, the description truncated in `--text-muted`, the push time ago, and at right the local clone in `--text-dim` or `not on this machine`; on a phone each row stacks into three lines. Archived ones and those already on the list are dimmed, not selectable, and say so in place of the time. Reading shows a `searching` orb; an error (gh not logged in) the server's text in `--danger`. The picked row takes the focus bar, and a setup-style panel opens under the list, titled with the slug: `use the clone at` with the path editable, or `clone it into` with `<clone dir>/<name>` (a refused path in `--danger` under the field), and a `--warning` line when its GitHub issues are off. Setup's pinned bar ends it: `← back` when there is somewhere to go back to, `add and set up →` as the primary, `cloning…` or `adding…` beside a `connecting` orb while it works. It then opens the new project's first setup step; a warning from adding (labels that could not be made) shows in the status line.
- Home: touches per merged pull request for the last 7 and 30 days as two panes side by side, the number at 20 with the count of merged pull requests under it in `--text-dim`; then the tokens per merged pull request the same way (in and out at 20, cache under it); then one row for what needs you (`--signal` when not zero) that links to the inbox; then the latest finished runs, each with its pull request, its tokens and its touch count. Nothing is answered here. With no merged pull request yet the number is a dim `–` and one line says what will appear.
- Overview: what needs you (the count in `--signal`, then each card's first line with its project, linking to the inbox); one row per project (working, queued, touches per merged pull request over 30 days, `live` in `--accent`, `dry run` or `setting up` in `--warning`), linking to its home; the machine as three panes (agents out of the cap over every project, load per core, free memory; `--warning` past a limit); tokens today per project when usage is recorded. Nothing is answered here.
- Inbox with more than one project: a row of filters (`all` and each project, the selected one in `--accent-dim`), and each card names its project before its kind.
- Settings: a list of sections on the left in sentence case, as places (`Tracker`, `Agent`; a row of them across the top on a phone), the open one in `--accent-dim` with its name in the address; a section with unsaved changes carries a `--warning` dot, one with a refused field a `--danger` dot, and the checks show their failing count in `--danger`. The open section is one panel: `--surface` with a hairline border and 4px radius, a header on `--surface-raised` with its title at 20 and one line at 13 on what it is for, then rows of 16px vertical padding (label at 15 and hint at 13 at left, the control at right; the section list at 15), then a save bar on `--bg` with the save at right. Hints are `--text-muted`, defaults a small bordered badge. A choice of a few values is a row of joined buttons, the chosen one in `--accent-dim`; how agents may act is two option cards, the chosen one bordered in `--accent`.
- Empty inbox: `0 need you` and `the army is working`, or `nothing running` when it is not.

## Voice

Terse operator, lowercase. `3 working · 1 needs you`, `waiting on ci`, `merged 4m ago`. Errors say what failed and what to do: `gh is not logged in. run gh auth login, then retry`. The shogun and ninja image belongs to the name and the README; the interface itself says `agents`, `runs` and `roles`, so nobody has to learn a vocabulary to use it.
