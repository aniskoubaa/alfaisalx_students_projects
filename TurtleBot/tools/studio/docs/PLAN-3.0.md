# TurtleBot Studio 3.0: build plan and progress

Design: [DESIGN-3.0.md](DESIGN-3.0.md). Nothing here has been tried on the real robot unless a line says so.

## Progress

| Stage | State |
|---|---|
| 1. Foundation: shell, look, connect and status, map view, E-stop | Built 2026-12-28, tested with the simulated robot |
| 2. Plan: maps, draw, check, rehearse, upload | Built 2026-12-28, tested with the simulated robot |
| 3. Trip: live view, stop, start | Robot side built 2026-12-28; screen not yet |
| 4. Record: checklist, history, go / no-go | Not started |
| 5. Learn: lessons, beginner mode, forms, plain errors | Not started |
| 6. Move over the other screens | Not started |
| 7. Extras: phone page, ghost drive, practice, relocate | Not started |
| 8. Release 3.0.0 | Not started |

## Layout

| Part | Place |
|---|---|
| New interface source | `ui/v3/src/` |
| Build | `npm run build:v3` in `ui/`, output `web/v3/` (committed) |
| Address | `http://127.0.0.1:<port>/v3/?token=<token>` |
| Connection code shared with 2.x | `ui/src/api/` |

## Rules for every stage

- The E-stop is visible and uncovered with every dialog and panel open, on a wide and a narrow window. Space and Escape stop on every screen.
- A command that moves the robot needs a confirmation in the interface and `confirm: true` at the bridge.
- A state Studio does not know is shown as unknown, never as ready or stopped.
- Each stage ends with its tests passing.
