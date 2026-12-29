# TurtleBot Studio 3.0: design

Status: proposed on 2026-12-25, approved by the owner on 2026-12-28. Build progress is in [PLAN-3.0.md](PLAN-3.0.md).

## 1. Intent

Studio 2.x is a set of screens for separate jobs, and the delivery still needs a terminal for planning, checking and watching. Studio 3.0 is one "mission control" screen built around the live map, for three people: the person running the campus delivery, a lab student who has never used the robot, and an audience at a demo.

The pains it must remove: finding and connecting to the robot; making a map and a route; not knowing what the robot is doing or why it stopped; things failing without saying why.

No deadline. Quality first, in stages.

## 2. Goals, non-goals, anti-goals

**Goals**
- Go from a saved map to a rehearsed route on the robot without a terminal.
- Watch a delivery live, stop it, and start it, from Studio.
- A new student connects and finishes the first lesson without help.
- Everything 2.2.4 can do is still possible in 3.0.

**Non-goals**
- Several robots at once, elevators or doors, accounts and logins, a cloud service.
- Changing how the robot navigates.

**Anti-goals** (3.0 has failed if this happens, even with every feature in)
- The stop control is ever hidden, covered or slower to reach than in 2.2.4.
- Studio can move the robot without the person being asked first.
- A screen says ready or stopped when Studio does not know.

## 3. Constraints

- Windows installer and Linux launcher as today; the interface is served by Studio on the same computer.
- Nothing needs `sudo` on the robot.
- The front-panel menu keeps working without Studio.
- Features are built and tested with the simulated robot; anything about the real robot is marked not verified until tried.

## 4. Approaches considered

| Approach | Trade-off |
|---|---|
| New mission-control home beside today's screens, which move over one by one | Releasable after every stage; two styles live side by side for a while |
| **Rewrite everything (chosen by the owner)** | One clean design; nothing is released until it is complete, and more chance of new faults |
| Features in today's layout first, restyle last | Useful tools soonest; every screen gets built twice |

## 5. What is rewritten

The **interface is written from scratch** in a new folder (`ui3/`, built to `web/v3/`). The server and the robot-side bridge are **kept and extended**: they are covered by the offline tests, and writing them again would add faults without anything the user sees. 2.2.4 stays installable and can be fixed at any time while 3.0 is being built.

## 6. The screen

- **Top bar:** robot, connection, battery, dock state, and the E-stop, always in the same place. Space and Escape stop, as today.
- **Centre:** the map with the robot, the route and the lidar. It is on every task screen.
- **Left rail:** Deliver, Drive, Maps and routes, Learn, Programs and code, Robot.
- **Right panel:** what the chosen task needs, one primary action at a time.
- **Bottom:** a timeline of what happened, in plain sentences.

Dark by default, with a light theme for bright rooms. Keyboard use and a narrow window keep working.

## 7. Features

**Delivery**
- *Draw and check a route:* click points on a saved map, plan, check, rehearse, upload. The existing route tools run inside Studio.
- *Live trip:* robot on the map, current leg, the text on its front screen, why it is holding, **Stop trip**.
  *Built:* the Deliver map shows the selected route on the saved map it was made on (straight lines between its points,
  not the driven path) and a band on the current leg. The robot is drawn only where the mission last reported it, for
  10 s; today the mission reports a position once, at the start of a trip home, so a full trip shows no robot.
  Past trips (the newest 20 logs) are listed below, read when the screen opens and after a trip ends; a log with no
  end is "unknown", never a success.
- *Start a trip:* only after confirming that a person is next to the robot; refused when the dock, battery or route check says no.
- *History and go / no-go:* pre-flight checklist and past trips with what went wrong.

**Students**
- *Lesson track:* connect, read sensors, undock, first spin; each step ticks itself from the robot's state.
- *Beginner mode:* speed capped at 0.15 m/s, no moving program starts on the dock, advanced programs hidden.
- *Forms instead of typed arguments,* with "Dry run first".
- *Plain errors:* a failed program shows one sentence and what to do, with the full output underneath.

**Extras**
- *Phone page:* "where is my food". Served from the computer, **off until switched on**, read only, behind a secret link, on its own port. It offers no control of the robot.
- *Ghost drive:* draw where a delivery route or a built-in motion would go before anything moves.
- *Practice with no robot:* a sample map and the simulated robot for planning and rehearsing.
- *Click to relocate:* click where the robot is on the map and confirm, to recover without docking.

## 8. Safety rules for the new controls

- **Stop trip** interrupts the running mission once, waits for it to end, cancels any navigation goal left, and leaves the navigation stack running. It is separate from the E-stop, which stays as it is.
- **Start trip** uses the same checks as the front-panel menu. The navigation stack is only started with the robot on the dock.
- **One thing drives at a time:** manual driving is refused while a trip runs or starts and while the robot docks or
  undocks. The bridge refuses a trip while a program, dock or undock is moving the robot, and a
  moving program while a trip runs or waits for navigation, or while the trip state cannot be read. Dock and undock
  follow the same rule. This holds for both interfaces.
- **Click to relocate** only sets the position estimate; it never starts motion.
- The phone page can never send anything to the robot.

## 9. Stages

Each stage ends with its tests passing and a local commit.

| Stage | Contents |
|---|---|
| 1. Foundation | New shell, look, connect and status, map view, E-stop |
| 2. Plan | Maps, draw, check, rehearse, upload |
| 3. Trip | Live view, stop, start, position from the mission's log |
| 4. Record | Checklist, history, go / no-go |
| 5. Learn | Lessons, beginner mode, forms, plain errors |
| 6. Move over | Drive, programs, code, robot menu, files, charts, logs, topics, Wi-Fi, settings, setup |
| 7. Extras | Phone page, ghost drive, practice, relocate |
| 8. Release | 3.0.0 with the old interface still selectable |

Delivery comes first after the foundation because the campus test needs it.

## 10. Not verified until tried on the robot

Stopping and starting a trip from Studio; whether the position in the mission's log is good enough for the live map; load on the robot's computer while Studio watches a trip (connecting mid-trip has stalled robot topics before, so connect before starting); click to relocate; the phone page on the campus network.

## 11. Left to the builder

Component library and styling details, file layout inside `ui3/`, exact wording, and the order of work inside a stage.

## 12. Choices made when the build started (2026-12-28)

The owner left the open points to the builder. Each can be changed.

| Point | Choice | Why |
|---|---|---|
| Where the new interface lives | `ui/v3/`, built to `web/v3/`, served at `/v3/` (section 5 said `ui3/`) | One dependency install and one set of tools for both interfaces |
| Code shared with 2.x | The connection code in `ui/src/api/`, the driving rules in `ui/src/features/teleop/controller.ts`, the editor component `ui/src/components/CodeEditor.tsx`, the helpers in `ui/src/lib/` and the menu's model and calls in `ui/src/features/menu/`. Every screen is new | That code is already tested, and apart from the editor has no interface in it |
| Where route tools run | On the robot, over Studio's connection | The installed Studio has no Python on the computer |
| Campus test (assumed, not confirmed) | The lab TurtleBot 4. The computer may not reach it over the campus network, so the front-panel menu stays able to run trips alone | On 2026-11-26 the laptop on the student network could not reach the robot |
| Connecting and mapping problems (not recorded) | The connection panel names the step that failed and the next thing to try | What went wrong was not written down |
| Jobs not moved yet | Open in the current interface; [PLAN-3.0.md](PLAN-3.0.md) lists them under Left to do | Nothing from 2.2.4 is lost while 3.0 is being built |

Choices made while building stage 5 (lessons and programs):

| Point | Choice | Why |
|---|---|---|
| Argument fields | `programs.json` gives each argument a type, unit, default, limits and choices, and each program a level. `tests/offline/test_studio_catalog.py` compares them with the programs | Help text is not read at run time |
| Advanced programs | `drive_test.py`, `motion_test.sh`, `motion_shapes.py`, `more_shapes.py`, `wall_approach.py`, `keep_distance.py`, `campaign.sh`, `motion_common.py` | Long or open-ended motion, or no obstacle stop or dock check (`drive_test.py`) |
| Beginner mode and the dock | Nothing that moves starts, dry runs included, unless the robot reports it is off the dock | Unknown is not "not docked" |
| Outside beginner mode | A real run of a program that needs the robot undocked is refused while it is on the dock; a dry run is not | The program would refuse anyway |
| Saving beginner mode | In Studio's settings, not the browser | The port, and so the browser's storage, can change between starts |
| Turning it off | Takes effect only once saved. Turning it on takes effect at once | The safer state wins when saving fails |
| Own files | Treated as moving unless Studio's scan of the code says otherwise; arguments are typed one per line | Nothing is split or guessed |
| Trip state not known | A program that moves is not started | It could be running |
| Lesson ticks | Steps 2 and 4 tick only for a run started from this page that ended with code 0 and was not stopped; step 4 never for a dry run. After a reload they tick again only after a new run | A run's kind cannot be told from the robot's list |
| Focus after a confirmed start | On the run's panel, not a button | Space then stops the robot |

Choices made while building stage 6a (Drive):

| Point | Choice | Why |
|---|---|---|
| Arming | A question with a box to tick, then the robot is asked again what is running | One click or a held Enter cannot arm |
| Space while driving, docking or undocking | Stops even when a button has the focus | A driver does not look where the focus is |
| A held key | A key that was held before arming, or through a stop, does nothing until it is pressed again | No key repeat starts the robot |
| Beginner mode | Forward and back at most 0.15 m/s, also while armed; the same while the setting is not known. The saved speed is not changed | Unknown is not "off" |
| Turn rate in beginner mode | Not capped further | Only forward speed was asked for |
| Another window takes over | This window stops sending and does not send "off" | "Off" would disarm the other window |
| Robot side | Arming is refused while a trip runs, starts or cannot be told, and while the robot docks or undocks; a dock or undock that starts later disarms | One thing drives at a time |

The current interface stays the one Studio opens until 3.0 is complete.

Choices made while building stage 6b (code, files and the robot menu):

| Point | Choice | Why |
|---|---|---|
| Addresses | `#/code` (Programs), `#/code/edit`, `#/code/files`, `#/robot/menu`, shown as tabs in the panel | One place for each job; the rail stays as it was |
| Room for code | On these three the panel takes two thirds and the map one third, in wide windows | The map stays on screen; 360 px is too narrow for code |
| Editor | The current interface's editor component, loaded when the Code screen opens, with a new editor for each file | Undo in one file can no longer bring back another file's text |
| Arguments in the editor | Typed in one box, as in the current interface, with **Save and dry run** where the program has one | A form cannot follow a program that is being changed |
| Starting from the editor or Files | The same checks as every run. An E-stop or a lost connection while saving or copying means nothing starts | One way to start a program |
| A save with no answer | The file (or menu) is read back; it counts as saved only if it is the same | Never shown as done when not known |
| A copy that failed | Said as possibly partly done, and the folders are compared again | The robot side is not all or nothing |
| Comparison with a side unknown | Every row says "Not compared" | "New" would claim the robot does not have it |
| Delete on upload | If the preview lists nothing to delete, deleting is left off for that upload. When files are listed, the robot's folder is listed again at the upload, as in the current interface | An empty list never deletes. A file that appears after the preview can still be deleted without having been shown |
| Beginner mode on the Code screen | Every file is listed and can be edited; Run refuses what beginner mode does not allow | Editing moves nothing |
| Unsaved changes | Leaving the Code or Robot menu screen asks, and so does closing the window; the text is kept either way | Asked for; nothing is lost by moving around |
| After a new connection | A file with no changes is read again. Unsaved text and menu changes are kept and marked; the robot's menu is read again beside them | Nothing from before is shown as current |
| New program and menu entry | Forms in the panel, not dialogs | A dialog is only used for a yes or no |

Choices made while building stage 6c (maps, Wi-Fi, logs, settings, help, topics and charts):

| Point | Choice | Why |
|---|---|---|
| Addresses | `#/maps/build` for building maps; `#/robot/wifi`, `/logs`, `/settings`, `/help`, `/topics`, `/charts` as tabs | One place for each job; the rail stays as it was |
| Map while building | The live map, with **Follow robot**; drawing a route keeps showing the saved map | They are different maps |
| Driving while mapping | The Drive panel itself, under the mapping buttons | One way to drive, with the same checks |
| Mapping changes state | Driving ends and cannot be armed while the robot starts, saves or stops mapping, on the Drive screen too | New robot processes can stall the base |
| A save with no answer | The state is read again; a map counts as saved only when the robot reports it | Never shown as done when not known |
| Mapping state after a new connection | Unknown, and the buttons are off, until the robot answers | Nothing from before is shown as current |
| Names | Typed in the panel, not in a dialog | A dialog is only used for a yes or no |
| Joining the hotspot | Asks first (the current interface does not) | It can cut the connection to the robot |
| Adding a network | Progress in the panel; after the next connection the stored result is asked for once, with a message on any screen | The connection usually drops during the change |
| Settings | Only the changed values are sent; unsaved edits are kept and leaving asks | Another screen's setting is never overwritten |
| Values under a chart | Shown as current only from this connection's status reports; the plotted history stays | An old value must not read as now |

Choices made while building stage 6d (setup, status, readouts and alerts):

| Point | Choice | Why |
|---|---|---|
| Setup wizard | A screen at `#/robot/setup`, not a dialog; on a first run Studio's window goes there by itself | A dialog is only used for a yes or no, and the E-stop stays uncovered |
| First run not known | The wizard opens only when the settings were read and say setup is not done | Unknown is not "not done" |
| Another address in the wizard | Identity, login and test start over | A result belongs to one robot |
| Robot password | Typed only in the terminal window, which opens to the address shown | Studio never sees it |
| Home screen | Its readings are **Robot, Status**; a value not reported in the last 3 s is "unknown" | An old value must not read as now |
| Drive readouts | Under the Drive panel, with the driven path on the map; reading older than 1.5 s is "unknown" | As the map's own notes |
| Alerts | A count in the top bar and an **Alerts** tab (the list left **Charts**); a critical one also shows as a message; "unknown" until the list is read | The count must lead to the list |

Choices made while building stages 7a and 7b (practice and ghost drive):

| Point | Choice | Why |
|---|---|---|
| Where practice works | Only Studio run from source; elsewhere the panel says why | The installed app has no Python for the route tools |
| When it is offered | Only while no robot is connected, being searched for or reconnecting | Its E-stop reaches only the simulated robot |
| What practice refuses | Everything not on two allow-lists, one in Studio and one in the bridge: running, copying, driving, docking, Wi-Fi, key login, terminals | A new command is refused until someone allows it |
| Files of practice | Its own folder, `practice_home` in the Studio settings folder | The simulated bridge would otherwise use the person's home |
| What practice leaves alone | Saved and trusted robots, the last robot address, lesson ticks, the Wi-Fi result check | It is not a robot |
| Ghost geometry | Written again in `ui/v3/src/logic/ghost.ts`; `ghostCases.json` is produced from the Python programs and checked by both test sets | The interface cannot run Python, and a silent difference must fail a test |
| When the ghost shows | While the form is open with values the program accepts, and nothing is moving or starting | It is a preview, not a progress view |
| What the ghost claims | "Approximate", and that it does not look for obstacles; a path the program would refuse says so | It never says the way is clear |
