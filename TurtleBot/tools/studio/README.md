# TurtleBot Studio - technical README

**New to Studio? Start with the short student guide: [INSTALL.md](INSTALL.md).** This README has the full details.

Student guides (version 2.0):

- [First connection](docs/FIRST-CONNECTION.md): the one-time setup over the Ethernet cable.
- [Everyday use](docs/EVERYDAY-USE.md): start, connect, run a program, edit code, quit.
- [Live view and driving](docs/LIVE-AND-DRIVING.md): the lidar map, driving by hand and its safety rules, charts, events, robot logs.
- [Find the robot](docs/FIND-THE-ROBOT.md): when the robot's address has changed.
- [Maps and routes](docs/MAPS-AND-ROUTES.md) (2.1): map a place from Studio, manage saved maps, upload a route, change the current route.
- [Robot menu](docs/ROBOT-MENU.md) (2.1): hide and add entries on the robot's front-panel menu.
- [Troubleshooting](docs/TROUBLESHOOTING.md): what you see and what to do.

## Quick start

TurtleBot Studio is the recommended way to work with the lab robot (task [TB-27](../../ROADMAP.md#tb-27-desktop-control-app-for-connecting-file-sync-and-running-programs)). It runs on your own computer, opens in your browser, finds the robot, shows its status, copies and runs programs and has an emergency stop. Nothing is installed on the robot. Built and tested over the Ethernet cable on 2026-10-24 with the robot docked and no motion; the checks still open are listed under [Not verified yet](#not-verified-yet).

1. Install Python 3.10 or newer from python.org. On Windows, tick **Add python.exe to PATH** in the installer. You also need the OpenSSH client (`ssh`), which Windows 10 and 11, macOS and most Linux systems already have.
2. Get this folder (`TurtleBot/tools/studio/`) from the repository.
3. Start it:
   - **Windows:** double-click `Start TurtleBot Studio.cmd`.
   - **macOS and Linux:** in a terminal in this folder, run `bash start-studio.sh`.
   - **Any system:** run `python studio.py` (on Windows `py studio.py`). The program prints an address like `http://127.0.0.1:8765/?token=...` and opens it in your browser. Keep that address private. If port 8765 is busy, the next free port is used.
4. Connect the computer to the robot: join the same Wi-Fi (`Students` or the robot's own `Turtlebot4`), or plug in an Ethernet cable ([HOW-TO-CONNECT.md](../../HOW-TO-CONNECT.md#connect-with-an-ethernet-cable-no-wi-fi-needed)).
5. In Studio press **Discover**, pick the robot from the candidates, and press **Connect**.
6. If Studio says **key not set up**, open **Tools, Set up key login**. A terminal window opens; type the robot's `ubuntu` password there (`turtlebot4`; the app never sees it). Then press **Connect** again.

Try it without a robot: open `web/mock.html` in a browser to see the interface with fake data, or start the app with `python studio.py --fake` for a demo with a simulated robot (it says nothing about real robot behaviour).

### Quick start without Python (version 1.2)

From version 1.2 Studio is also built as a single file per system, so no Python is needed.

1. Windows, from 2.0: install from [TurtleBot/Download/](../../Download/README.md) (the easy way, no GitHub account). Otherwise: download `TurtleBotStudio.exe` (Windows) or the `TurtleBotStudio` binary (macOS, Linux) from the artifacts of the GitHub Actions build "turtlebot-studio-build" (see [Building the app](#building-the-app)).
2. Double-click it (Linux and macOS: see below). A console window opens and shows the address of Studio; your browser opens it and the [setup wizard](#the-setup-wizard) starts on the first run. **Closing the console window stops Studio.**
3. The file is not code-signed, so your system warns you once:
   - **Windows SmartScreen:** click **More info**, then **Run anyway**.
   - **macOS Gatekeeper:** right-click the file and choose **Open**, or remove the quarantine flag in a terminal: `xattr -d com.apple.quarantine TurtleBotStudio`.
   - **Linux:** make it executable first: `chmod +x TurtleBotStudio`, then run `./TurtleBotStudio`.

Running from source (`python studio.py`, steps above) still works and does the same.

## What's new in 2.2.4

Version 2.2.4 (2026-12-24). Install it over any earlier version; your settings stay. Tested offline, in a simulated robot folder and in the app with its simulated robot; **NOT VERIFIED on the real robot**.

- **E-stop keys work with a slider or a list focused.** Before, Space or Escape went to the control and no stop was sent.
- **Only one window drives.** With two Studio windows open, the one that armed driving last drives; the other is disarmed and told why.
- **A program you replace is reloaded** in the editor, and Studio asks first if the open file has unsaved changes.
- **Robot menu changes you have not saved stay** when you leave the screen and come back.
- **Join the robot hotspot changes nothing with the simulated robot.** Before, it switched the computer's real Wi-Fi.
- **The Maps screen fits a narrow window.**
- **Delivery package (deploy with `deploy.py`):** a failed or stopped leg now cancels navigation before anything else happens, a failed Dock action lets the dock sensor decide, and the Stop button is read while navigation is being cancelled. See the stopping rules in [delivery/README.md](../../delivery/README.md).

## What's new in 2.2.3

Version 2.2.3 (2026-12-23). Install it over any earlier version; your settings stay. Tested offline, in a simulated robot folder and in the built app with its simulated robot; **NOT VERIFIED on the real robot**.

- **Delivery package (deploy with `deploy.py`):** the mission refuses a route whose map or masks differ from the ones the running navigation stack loaded (`routes/current` repointed without restarting the stack), and `campus_gate.py` no longer counts "Back to the lab" trips, other routes' runs or the same run twice, and reports a trip file without a result line.
- **Files:** the comparison leaves the robot's links out, an upload does not write through a link (the live delivery release), and the robot's maps, routes, menu, releases and logs are never offered for deletion.
- **Browse button for the folder on this computer** (Files and Settings): opens the computer's own folder window, so you no longer have to type or paste the path. On Linux it needs `zenity` or `kdialog`.
- **A route copied half way is no longer "Ready".** The Routes list and **Use this route** now also look for the map and mask images that `map.yaml`, `keepout_mask.yaml` and `speed_mask.yaml` name (for example `map.pgm`), not only for the four yaml files. Before, a route that reached the robot through **Files** or `scp` without its images was listed as Ready and could be chosen; Nav2 then could not start. `route_check.py` (and so the **Check** button) reports each missing image as an error, and `robot/start_stack.sh nav` refuses such a folder before it starts anything. An empty `image: ""` line is ignored.
- **Files sync leaves the robot's links alone.** `routes/current` (and `delivery`) are links, not files: they are no longer listed, compared or offered for deletion. With **also delete files on the robot** ticked, the robot's `maps/`, `routes/`, `menu/` and `delivery-releases/` folders are never in the delete list.
- **A cable address that is gone is reported as "robot not reachable".** Windows ssh answers `connect to host fe80::...%8 port 22: Unknown error` when the cable is out or the interface number changed; Studio showed that raw line. Any failure of the connect step now maps to "robot not reachable" (and so to the normal reconnect and network search).
- **"Robot not reachable" says what to try.** Home now points to the address on the robot's front-panel screen and to the robot's own hotspot (its name and address come from Settings).
- **The browser tests no longer fail now and then on a button or a toast colour in the dark or light check.** The scan ran while a button or a toast was still fading; it now waits until every finite animation and transition has ended (shown with transitions slowed to 1 s: the old fixed wait failed every time, the new wait never). Nothing in the colours changed.

## What's new in 2.2.2

Version 2.2.2 (2026-12-19) adds a route check and fixes three upload and download failures. Install it over any earlier version; your settings stay. The new code was tested offline, in a simulated robot folder and in the built app with its simulated robot (where the Check button answers "route checker not found", because the simulated robot has no delivery package); **NOT VERIFIED on the real robot**.

**Routes, Check.** Each route in the Routes table has a **Check** button. It runs the delivery package's `route_check.py` on the robot for that folder, with its map, and lists errors and warnings (hand-off pose against the dock, leg time, start battery, poses on free map cells). It only reads. It needs a delivery package deployed after 2026-12-16; an older robot answers "route checker not found".

**Three upload and download fixes (2026-12-18).** Found by using the app against a simulated robot folder over the same commands it sends to a real one (**NOT VERIFIED on the real robot**):

- A folder path pasted with quotes around it, as Explorer's "Copy as path" gives it, is accepted (Files screen and settings). Before, it was reported as not existing.
- **Download from robot** no longer fails when a file in the robot folder has a name that starts with `-`.
- A route folder without the map or mask image its yaml files name is refused, with the missing file named. Before, it was uploaded and listed as Ready.

## What's new in 2.2.1

Version 2.2.1 (2026-11-28) fixes a bug that was in every earlier version. When Studio served a file of the interface (anything under `/v2/` or `/classic/`), it sent the file and then a second, stray "404 not found". The browser reuses its connection, so that stray answer became the reply to its next request: a button, a list or a page step could fail at random, more often on slower computers. Found by the browser tests on GitHub's Linux machine; `test_studio_v2_backend.py` now checks that one connection gets exactly one answer per request.

## What's new in 2.2

Version 2.2.0 (2026-11-28) makes Studio easier to find your way around, and its code easier to read. The review behind it is in [docs/DESIGN-2.2-USABILITY.md](docs/DESIGN-2.2-USABILITY.md).

- **Home asks what you want to do.** After connecting, six buttons: Drive the robot, Run a program, Write your own program, Make a map, Change the robot's menu, Copy a folder to the robot. If the robot is on its dock, a line above them says so, with an Undock button. The detailed numbers are below, under "Robot status".
- **The menu on the left is grouped in plain words:** Use the robot, Make your own, Check on it, Set up. Overview is now Home, Live is Drive, Tools is Settings and help. The addresses (`#/live` and so on) did not change.
- **Programs and Code link to each other.** Each program has an Edit code button; each file in Code has a Run button that asks the same movement question as Programs.
- **One clear way to connect:** Connect when the address is known, otherwise Find my robot. The other ways are under "Other ways to connect".
- **The arguments box shows the program's own example** (from the program list, or from the "Run it on the robot:" line of its description, which the robot now sends as `example`). It no longer suggests `--turns 1` for every program.
- **Starting a moving program on the dock** now says "The robot is on its dock. Undock it first." with an Undock button.
- **Code:** the Python source is now small modules in `desktop/` and `bridge/`, one job each; `bundle.py` joins them into the same `studio.py` and `robot_bridge.py` as before ([ADR-0008](docs/adr/0008-small-source-modules-joined-into-single-files.md)). A checker proved every function moved without a change. Which file holds what: [docs/CODE-MAP.md](docs/CODE-MAP.md). The design with diagrams: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Status: offline, unit and browser tests against the simulated robot. **Not tried on the real robot yet.**

## What's new in 2.1.1

Version 2.1.1 (2026-11-26) is a small fix on the Programs screen. Pressing **Run** with an empty arguments box on a program that needs an argument (for example `motion_shapes.py` and `more_shapes.py` need a shape) used to start the program, which then stopped with "the following arguments are required: shape". Now the box shows what the program needs ("needs: shape (see examples below)"), and Run does not start anything while the box is empty: Studio puts the first safe example (a dry run, nothing moves) into the box and says so in a short message. Change the text if you like, then press **Run** again. Boxes with text, programs whose arguments are all optional, and the confirmation before a moving program starts are unchanged. Status: unit tested (vitest) only; **not tried on the real robot or in the installed app**. The 2.1.1 Windows installer is not built yet.

(Update 2026-11-26, later: the 2.1.1 installer is built and published in [TurtleBot/Download](../../Download/README.md) (smoke test OK) and is installed on one lab laptop. The same release adds the one-program-per-shape programs (`shape_circle.py`, `shape_square.py`, `shape_rectangle.py`, `shape_triangle.py`, `shape_hexagon.py`, `shape_star.py`, `shape_figure_eight.py`, `shape_spiral.py`, `shape_zigzag.py`, `shape_spin.py`, see [examples/README.md](../../examples/README.md)) with their catalog entries, and `robot_bridge.py` now sets `STUDIO_MOTION_CONFIRMED=1` for a moving program only after the person confirmed it in Studio, so those programs run from an empty arguments box. On the real robot on 2026-11-26: all ten shape programs passed `--dry-run` (nothing moved); `motion_shapes.py square --side 0.3` drove a full square (odometry end error 1.8 cm, 1.2 degrees); `more_shapes.py circle` stopped itself on an obstacle 0.25 m ahead, as designed. Not verified yet: a real run of each shape program and a run started from the installed Studio.)

## What's new in 2.1

Version 2.1 (2026-11-12) adds three screens: **Maps** (map a place from Studio and manage the saved maps), **Routes** (route folders, the current route, trip status) and **Robot menu** (edit the robot's front-panel menu). Status: tested offline, in the simulated robot (`--fake`) and with automated browser tests. **Nothing new has run on the real robot yet: every real-robot behaviour of the Maps, Routes and Robot menu screens is NOT VERIFIED**; the checks are listed under [Not verified yet](#not-verified-yet). A 2.1 Windows installer is not built yet because NSIS is not installed on the build machine, so [TurtleBot/Download](../../Download/README.md) still holds the 2.0 installer. (Update 2026-11-14: NSIS 3.13 is now installed and `TurtleBotStudio-Setup-2.1.exe` (8.9 MB, SHA-256 `7896C62D8DC6F2344FA918B12D0D8BE41BAFCE90D73691E7A29BE3667E121F11`) is published in TurtleBot/Download; the 2.0 installer was removed from that folder by the publish step and stays in git history. The installer itself has not been run: it was built and passed `python packaging/build.py --smoke --installer --publish`, SMOKE OK. Also on 2026-11-14 part of the Maps, Routes and Robot menu behaviour ran on the real robot, see [Tested on the robot 2026-11-14 (2.1)](#tested-on-the-robot-2026-11-14-21); the sentence about the real robot above is the state of 2026-11-12.) A single-file 2.1 app was built with `python packaging/build.py --smoke` into `packaging/dist` (git-ignored). Design: [docs/DESIGN-MAPPING.md](docs/DESIGN-MAPPING.md). Student guides: [Maps and routes](docs/MAPS-AND-ROUTES.md) and [Robot menu](docs/ROBOT-MENU.md).

### Architecture of 2.1

- Robot bridge (`robot_bridge.py`, still one file, streamed to the robot at connect time), in layers: pure helpers (names, map YAML, PGM read and downsample, grid encode, pose composition, route checks, link read and write); adapters (`StackRunner` runs the delivery scripts, `ProcessProbe` uses `pgrep -f`, `MapSource` reads `/map` and `/pose`; each has a fake for `--fake`); services (`MappingService` state machine, `MapLibrary`, `RouteLibrary`); handlers (`h_*`, thin: check arguments, call a service).
- Desktop (`studio.py`): pure helpers (map payload decode, cells to grey, PNG encoder, upload validation) and a `MapStore` that keeps the latest live map as a PNG and the last `mapping` event, replayed to a page opened later.
- Interface (`ui/`): feature modules `features/mapping`, `features/routes` and `features/menu` (pure `model.ts`, a store, components, typed API calls); the screens `screens/maps`, `screens/routes` and `screens/menu` only compose them.
- Still one bridge and one ROS participant (TB-25). `/map` and `/pose` are subscriptions on the existing node, created the first time `map_on` arrives. The delivery scripts start their own ROS processes, the same as the manual procedure, so driving is blocked while they run. Details: [docs/DESIGN-MAPPING.md](docs/DESIGN-MAPPING.md).

### New features

| Area | What it does |
|---|---|
| Maps | Left menu entry after Live. A state badge (Not mapping, Starting mapping…, Mapping, Saving the map…, Stopping…, Error) and the buttons **Start mapping**, **Save map**, **Stop mapping**, **Clear error**, each enabled only when the state allows it. The live occupancy grid with the robot, the lidar overlay, zoom and follow. The existing drive panel. A saved-maps table with preview, rename, download (zip) and delete. Student guide: [Maps and routes](docs/MAPS-AND-ROUTES.md) |
| Routes | List of route folders with **Ready** or incomplete status, waypoints, and where `current` points. **Use this route** with a confirmation naming the old and the new route. **Upload a route** from a folder made by `delivery/tools/plan_route.py` (four required files, name must be new, 32 MB limit). **Trip status**: menu, trip and navigation running, and the last lines of `menu.log`. Read only; trips start from the robot's front panel |
| Robot menu | Edits `~/robot_code/menu/menu.yaml`: hide built-in entries that are not locked, add up to 8 own entries, preview of the robot's screen, **Check with the robot**, **Save to the robot**, **Reload from the robot**. Student guide: [Robot menu](docs/ROBOT-MENU.md) |
| Fake robot | The simulated robot has a growing map: a 0.05 m grid ray-cast from the fake pose while it is mapping, so the map grows even without driving. Saving writes a real PGM, a YAML and placeholder graph and data files. Routes `home` and `route1` and a sample menu log are seeded. It says nothing about the real robot |

### Safety design

From [docs/DESIGN-MAPPING.md](docs/DESIGN-MAPPING.md) section 6:

1. Nothing in the mapping feature moves the wheels. Studio never undocks or docks by itself. Driving while mapping is the 2.0 teleop with every 2.0 rule.
2. Driving is disarmed when start, save or stop begins, and arming is refused while the state is `starting`, `saving` or `stopping` (new ROS processes can stall the base for up to about 12 s, TB-25).
3. Leaving the Maps screen disarms, as leaving Live does.
4. Saving never overwrites without `overwrite:true`, which the interface sends only after a second confirmation. Delete needs `confirm:true` and a danger dialog. Rename never overwrites.
5. Every name is checked against `^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$`, and every path is joined and checked to stay inside the maps or routes folder.
6. Stopping with unsaved mapping asks first.
7. Changing `current` is refused while a trip or the navigation stack runs, and needs a confirmation that names the old and the new route.
8. Upload refuses existing names, nested paths, missing files and bodies over 32 MB.
9. One stack at a time: start is refused while a navigation launch runs.

The menu adds these rules:

10. The robot's own checker (`delivery/menu_config.py`) is the single source of truth. Studio never parses the menu itself on the robot side and refuses to save when the checker is missing, when the text is over 16000 characters, or when the checker says it is not valid.
11. Saving is atomic: the new file is written as `menu.yaml.tmp` and renamed over `menu.yaml`, and the old file is kept as `menu.yaml.bak`.
12. Nothing moves when a menu is saved. Locked entries (trip, Dock, EStop, Power) cannot be hidden, renamed or moved.

### New bridge commands and endpoints

Bridge commands (replies are `{ok:true, ...}` or `{ok:false, error, ...}`):

| Command | What it does |
|---|---|
| `mapping_status` | Returns the mapping state, last error, last saved map, `unsaved`, `scripts_ok`, `other_stack` |
| `mapping_start` | Refused unless `idle` (also `other_stack`, `scripts_missing`). Disarms driving, runs `start_stack.sh map` |
| `mapping_save {name, overwrite?}` | Only in `mapping`. Existing name without `overwrite:true` gives `exists:true`. Runs `save_map.sh` |
| `mapping_stop` | Allowed in `mapping` and `error`. Runs `stop_stack.sh` |
| `mapping_reset` | Leaves `error`: the state is derived again from the processes |
| `map_on {hz, max_cells}` and `map_off` | Start and stop `map` events (zlib and base64 cells) and the map pose in `pose` events |
| `maps_list`, `map_preview`, `map_rename`, `map_delete {confirm:true}` | The map library |
| `routes_list`, `route_set_current {name, confirm:true}`, `trip_status` | Route folders, the `current` link, the menu log and process state |
| `menu_get`, `menu_check {text}`, `menu_put {text, confirm:true}` | Read the menu file, check a text with the robot's checker, save it atomically |

Events: `mapping` (on every state change, with a `result` after an operation) and `map` (a new grid). Desktop endpoints:

| Endpoint | Content |
|---|---|
| `GET /api/mapping` | Last mapping state seen |
| `GET /api/map/live.png` | Latest live map as a grey PNG, metadata in the `X-Map-Meta` header |
| `GET /api/maps/preview.png?name=&max=` | A saved map's preview |
| `GET /api/maps/download?name=` | A zip of the map's files |
| `POST /api/routes/upload` | Upload a planned route folder (32 MB limit on this path only) |

### Tests

| Test | What it checks | How to run |
|---|---|---|
| `tests/offline/test_studio_mapping.py` | Bridge: names, YAML, PGM, grid encode, pose composition, the state machine with a scripted runner, the map library, the fake bridge as a subprocess | `python TurtleBot/tests/offline/test_studio_mapping.py` from the repository root |
| `tests/offline/test_studio_mapping_desktop.py` | Desktop: PNG encoder, `map` event to PNG, `/api/map/live.png`, preview, download, `/api/mapping` | `python TurtleBot/tests/offline/test_studio_mapping_desktop.py` |
| `tests/offline/test_studio_routes.py` | Routes: list, current, refusals, upload checks, trip status | `python TurtleBot/tests/offline/test_studio_routes.py` |
| `tests/offline/test_studio_routes_unit.py` | Pure route helpers | `python TurtleBot/tests/offline/test_studio_routes_unit.py` |
| `tests/offline/test_studio_menu.py` | Menu commands against the checker | `python TurtleBot/tests/offline/test_studio_menu.py` |
| `tests/offline/test_studio_menu_unit.py` | Pure menu helpers | `python TurtleBot/tests/offline/test_studio_menu_unit.py` |
| `tests/offline/test_studio_e2e_maps.py` | Playwright against `studio.py --fake`: the Maps screen | `python TurtleBot/tests/offline/test_studio_e2e_maps.py` |
| `tests/offline/test_studio_e2e_routes.py` | Playwright: the Routes screen | `python TurtleBot/tests/offline/test_studio_e2e_routes.py` |
| `tests/offline/test_studio_e2e_menu.py` | Playwright: the Robot menu screen | `python TurtleBot/tests/offline/test_studio_e2e_menu.py` |
| `tests/offline/test_studio_e2e_v3.py` | Playwright: the 3.0 interface at `/v3/` (emergency stop, drawing, planning, rehearsing and saving a route, trips, lessons, programs, driving, the code editor, copying files, the robot menu, maps, Wi-Fi, logs, settings, help, topics and charts) | `python TurtleBot/tests/offline/test_studio_e2e_v3.py` |
| Vitest | Interface: model functions, stores, components of mapping, routes and menu | `npm test` in `ui/` |

The end-to-end tests skip with exit 0 when Playwright is not installed. All of these ran only offline and in the simulated robot.

Counts at the time of the build (2026-11-12), all with 0 failures: vitest 437 tests in 23 files, mapping 214, mapping desktop 83, routes 48, routes unit 44, menu 24, menu unit 46, end to end Maps 39, Routes 25, Robot menu 29; existing suites: end to end 138, v2 backend 235, bridge 115, desktop 140, templates 171, setup 135, upgrades 106, window 69. *Updated 2026-11-14 after the review fixes:* vitest 445, mapping 247, mapping desktop 84, routes 62, routes unit 89, menu 24, menu unit 46, end to end Maps 40, Routes 25, Robot menu 29; the existing suites unchanged and passing.

## What's new in 2.0

Version 2.0 (2026-10-30) has a new interface and a few new robot features. Status: tested offline, in the simulated robot (`--fake`) and with automated browser tests. **Nothing new has run on the real robot yet**; the checks are listed under [Not verified yet](#not-verified-yet). Student guide: [Live view and driving](docs/LIVE-AND-DRIVING.md).

### Architecture of 2.0

- The Python core is unchanged in design: `studio.py` (desktop side) and `robot_bridge.py` (robot side, one ssh bridge with one ROS participant). It was extended with new bridge commands and endpoints (see [Architecture](#architecture)).
- The interface is new: React 18 and TypeScript (strict), built with Vite. The source is in `ui/`. The build output is in `web/v2/` and **is committed**, so running Studio needs no Node and no npm. The packaged app is still one file.
- The 1.3 interface is kept as the classic interface. `/` serves the 2.0 interface, `/classic/` serves the 1.3 one (`web/index.html` and its files). The setting `ui` (`v2` by default, or `classic`) chooses which one `/` serves. In the interface: **Tools, Settings, Use the classic interface**.
- Runtime is still the Python standard library plus static files. npm packages are needed only to build the interface. Fonts (IBM Plex) and styles are bundled; nothing loads from a CDN.

### New features

| Area | What it does |
|---|---|
| Layout | Left menu: Overview, Live, Programs, Code, Files, Charts, Logs, Wi-Fi, Topics, Tools. Settings is opened from Tools. E-STOP top right (Esc or Space). Light and dark theme. Usable at phone width (read-only plus E-STOP) |
| Overview | The 1.3 Dashboard. When connected it shows a short summary and a **Change robot** disclosure. Connection routes are named in words (Ethernet cable, Wi-Fi, robot hotspot, typed address) |
| Live | Lidar map with the robot, an odometry trail, range rings, zoom, follow or free view, robot up or north up, nearest-obstacle line |
| Driving | Joystick and W/A/S/D or arrow keys, armed with a confirmation. See "Safety design of driving" below |
| Charts | Battery, voltage and current, speed, message rates, CPU and temperature, Wi-Fi. 5, 15 or 30 minutes. Studio keeps 30 minutes at 1 Hz in memory (`GET /api/history`) |
| Events | Alerts with severity (info, warn, critical) and an activity list, in a drawer. Raised by conditions on the live data (battery, e-stop, dock, lidar silent, odometry stall, weak Wi-Fi, high temperature, wrong robot clock, connection, programs, driving). Saved in `events.jsonl` |
| Logs | Read-only robot journal (`journalctl`, no sudo) for an allow-list of units, with lines, since, a text filter and a warnings-only filter. Copy and save as file |
| Command list | **Ctrl+K** (**Cmd+K**): go to a screen, Discover, Connect, Disconnect, health check, copy diagnostics, theme, settings. No movement commands. **?** shows the shortcuts |
| Files | Optional **also delete files on the robot that are not in my folder**: off by default, dry run first, then a danger confirmation (the backend refuses `delete` without `confirm_delete`). 1.3 never offered delete |
| Parity with 1.3 | Wi-Fi join, Topics, Tools, Settings (including trusted robots) and the setup wizard are ported with the same rules |
| Smaller fixes | The E-STOP result is a checklist, not raw data. A program stopped by you is reported "was stopped" and not as an error. `/favicon.ico` answers 204. The robot's hello is replayed to a page opened later |

### Safety design of driving

Driving by hand must leave the robot controllable when anything fails. The design has these parts:

1. **Arm first.** `teleop_arm {on:true}` is refused when the e-stop is on, the robot is docked, the dock state is not known yet, a motion program is running, ROS is not ready, or the battery is below 10 %. The interface asks for a confirmation ("I am next to the robot and about 1 m around it is clear").
2. **Watchdog on the robot.** The bridge publishes zero velocity once when no `teleop` message has arrived for 0.3 s, then holds. This does not depend on Studio or the network. The interface sends at about 10 Hz only while a key or the stick is held, and sends one zero on release.
3. **Limits.** Default 0.15 m/s and 0.60 rad/s. Caps 0.30 m/s and 1.20 rad/s, enforced in the bridge. The user limits (Settings, `teleop_linear` and `teleop_angular`; floors 0.02 and 0.10) can only lower them. Studio overwrites any limit the page sends, so the page cannot raise them.
4. **Sequence numbers.** A `teleop` message with a `seq` that is not higher than the last one is ignored (late packet). The counter restarts at every arm.
5. **Idle disarm.** 60 s without a non-zero command disarms. A zero command does not keep the arm alive.
6. **Automatic disarm (zero velocity sent each time).** E-stop; the last event-stream client disconnecting; connection lost, reconnecting, connecting or disconnect; Studio quitting; bridge shutdown; docking; a motion program starting; the STOP file; ROS not ready; battery below 8 %. In the interface also: leaving Live, window hidden or blurred, three failed sends.
7. **No re-arm after a reconnect.** Studio sends `teleop` only to the same bridge process that was armed (generation check). A new bridge process always starts disarmed.
8. **Colours and words.** Red is only for E-STOP and destructive actions. Amber means driving is armed (a bar across the top). Every state is also written in words.

### Tests and CI

| Test | What it checks | How to run |
|---|---|---|
| Python offline tests | `tests/offline/test_studio_v2_backend.py` (new), `test_studio_bridge.py`, `test_studio_desktop.py`, `test_studio_templates.py`, `test_studio_setup.py`, `test_studio_upgrades.py`, `test_studio_window.py`, `test_pure.py`, `test_sim_runs.py` | `python TurtleBot/tests/offline/<file>.py` from the repository root |
| Vitest (unit and component) | The interface: state, API client, Live model, drive controller, charts, wizard and Wi-Fi logic | `npm test` in `ui/` |
| Playwright end to end | `tests/offline/test_studio_e2e.py` starts `studio.py --fake` and drives a real browser (Edge, else Chrome, else Chromium) through the first run, connect, E-STOP, Programs, Code, Files, Wi-Fi, Topics, Tools, Settings, Live (arming refused while docked, arm, hold W, release, E-STOP, battery refusals), Charts, Events, Logs, Ctrl+K, theme, phone width and `/classic/`, and checks for console errors. It skips with exit 0 when Playwright is not installed | `python TurtleBot/tests/offline/test_studio_e2e.py` |
| Accessibility | axe-core scans of 14 screens in light and dark inside the end-to-end test: no serious or critical findings at the time of the build | Part of the end-to-end test |
| CI | `.github/workflows/turtlebot-studio-build.yml`: Node 22, `npm ci`, lint, typecheck, test, build; on Linux it fails if `web/v2` differs from the committed files; runs the Python tests and the end-to-end test; then builds the packages | Push a tag `studio-v*` or start it by hand |

Counts at the time of the build (2026-10-30), all with 0 failures: vitest 219 tests in 19 files, v2 backend 235, end to end 138, bridge 115, desktop 140, templates 171, setup 135, upgrades 106, window 69.

## What's new in 1.3

Version 1.3 (2026-10-24) makes Studio easier to install and keep connected. The student guides above describe each part.

| Area | What changed |
|---|---|
| Installer | Windows: `TurtleBotStudio-Setup-1.3.exe` (NSIS, per user, no administrator rights, Start menu and desktop shortcut, uninstall in Apps; the settings folder is kept). macOS: `TurtleBotStudio-macOS.zip` with a `.app`. Linux: the binary plus `install-linux.sh` (add-only, prints how to undo) |
| Own window | Studio opens in its own Edge or Chrome app window, with no console window. Without Edge or Chrome it uses the default browser. Setting **How Studio opens**. A second start opens the window of the running copy (`instance.json` in the config folder) |
| Stopping | **Tools, Quit Studio**. The installed app also stops about 45 s after its last window closes (`--stay-open` keeps it running; from source it stays open unless `--exit-when-closed` is given) |
| Find the robot | **Search the whole network**: checks port 22 on every address of this computer's /24 network(s), reads the neighbour table for Raspberry Pi network cards and confirms the robot by its host key. Only when you press the button |
| Reconnect | When the link drops, Studio reconnects by itself (2 s to 30 s apart, up to 10 minutes), trying the last address and then a quick discovery. It never restarts programs or releases the e-stop. **Stop reconnecting** cancels; the setting **Reconnect by myself** turns it off |
| Diagnostics | **Tools, Copy diagnostics**: version, system, connection, settings summary and the last log lines, with tokens and passwords removed. Copy or save as a file |
| Updates | At most once a day Studio reads `version.json` from this repository on GitHub (no identifiers sent) and shows a banner when a newer version exists. **Tools, Check for updates**; can be switched off in Settings |
| Save | Saving an unchanged file no longer writes a `.bak` copy ("No changes to save") |

## What's new in 1.2

Added 2026-10-24 (S-a to S-d):

- **One file per system (S-a).** `TurtleBotStudio.exe`, or a binary for macOS and Linux, built with PyInstaller. No Python install needed.
- **First-run setup wizard (S-b).** Six steps: ssh present, robot address, robot identity, key, key login, test. See [The setup wizard](#the-setup-wizard).
- **Join any WPA/WPA2-personal network (S-c).** The Wi-Fi tab can put the robot on any such network. You type the Wi-Fi password in Studio and the robot password in the terminal. See [The Wi-Fi tab: join a network](#the-wi-fi-tab-join-a-network).
- **Works with any TurtleBot 4 (S-d).** New settings for the robot's hostname, user, hotspot name and address, cable address and key file, and a list of trusted robots instead of one pinned key. See [Settings](#settings).

## What's new in 1.1

Added 2026-10-24 after the first round of feedback:

- **Programs tab explains every program.** Each of the 21 entries (the 16 examples and 5 templates, listed in `programs.json`) is a card with a plain summary and badges (moves, safe on the dock, needs undock, helper). **What does it do?** shows its arguments, clickable examples, how it stops and notes.
- **Code tab:** write your own program and run it.
- **Wi-Fi tab:** a guide to connecting over Wi-Fi.
- **Charging is shown correctly.** The Create 3 always reports `power_supply_status` 0 (unknown), so Studio now judges charging from the battery current (positive means charging) and shows Charging (A), Full or On battery.
- Motion detection ignores comments and docstrings in a program's code.
- File access on the robot is limited to the home folder (never `~/.ssh`, no `..`, no symlinks out of it).

## Using Studio

Safety rules first:

- **E-STOP** is always visible at the top. Press it, or press **Esc** or **Space**. It sends zero velocity ten times, creates `~/STOP`, stops the motion programs, switches the drive motors off and cancels a dock or undock. A red banner stays until you press **Release e-stop** and confirm.
- Anything that moves the robot (Undock, Dock, motion programs) asks for a confirmation. Read it before you confirm.
- **Stay next to the robot** while it moves, with about 1 m of clear floor, as in the [safety checklist](../../examples/README.md#safety-checklist-before-anything-moves).
- The lidar can stay switched off after an undock (seen on 2026-10-24, [MAINTENANCE.md](../../MAINTENANCE.md#known-issues)). If programs report "no /scan", press **Start lidar motor** on the Dashboard.

Tabs:

| Tab | What it does |
|---|---|
| Dashboard | Live status once a second: battery, docked or not, odometry age and rate, lidar, hazards, Wi-Fi, CPU and temperature, a clock warning, the ROS service. Undock and Dock buttons (with confirmation), **Start lidar motor**, and a health check (13 checks; "robot clock" fails while the clock is wrong) |
| Programs | Lists the programs in `~/robot_code`, runs one with arguments, shows its live log, stops it, or stops all. Motion programs need the confirmation box ticked, otherwise Studio refuses ("motion needs confirmation") |
| Files | Compares a folder on your computer with a folder on the robot (sha1), uploads and downloads, has a dry run, and never deletes without a confirmation. **Sync and run** copies and starts a program in one step |
| Topics | Lists the ROS topics and watches up to four live |
| Wi-Fi | Shows "This computer" and "The robot" and three ways to connect, with a "You are here" marker: **A** the robot's own hotspot `Turtlebot4` (robot at `10.42.0.1`), **B** put the robot on a Wi-Fi network with **Join a Wi-Fi network** (from 1.2; in 1.1 it was **Add <network> to the robot**, this computer's network only), **C** the Ethernet cable. Also lists the networks saved on the robot (**Remove**, except protected netplan entries), the networks the robot can see (empty while it is in hotspot mode) and troubleshooting. Studio remembers the robot's address per network and Discover tries it |
| Code | A file list for `~/robot_code`, **New program** from a template, an editor with line numbers (Tab indents, Ctrl+S saves), **Save to robot**, **Save and Run**, **Stop**, **Revert**, **Open in VS Code**, live output and a "How robot code works" help box |
| Tools | Open a terminal on the robot, set up key login, open the robot in VS Code Remote-SSH (it adds a block to `~/.ssh/config` only after you confirm, and never removes anything), settings and the app log |

### The Wi-Fi tab: join a network

Version 1.2 (2026-10-24) replaces the old "Add to the robot" flow. It can put the robot on any Wi-Fi network, not only the one this computer is on. The old text is kept below under [The Wi-Fi tab: Add to the robot (1.1, history)](#the-wi-fi-tab-add-to-the-robot-11-history).

Supported: **WPA or WPA2 personal** (one shared password). Not supported: WPA2/WPA3 enterprise (802.1X, for example `eduroam`), open networks, WPA3-only networks, and networks that need a login page (captive portal).

How to use it:

1. Open the Wi-Fi tab. Pick a network from **Networks the robot can see** (press **Use**) or type its name. The robot cannot scan while it runs its own hotspot, so in that case type the name (this also covers hidden networks).
2. Type the Wi-Fi password in Studio. Optionally tick **Switch the robot to it now and test it**.
3. Press the add button and confirm. A terminal window opens on your computer. Type the robot's `ubuntu` (sudo) password there, and only that password. It is `turtlebot4`.
4. If you ticked switch now, the robot joins the network with a 45 s timeout. Studio shows the result and the robot's new IP address, and remembers the address so **Discover** finds it.

What happens to the Wi-Fi password:

- It is sent once, through the existing ssh link, to the robot-side helper, which keeps it in memory for at most 3 minutes.
- The helper hands it only to a process of the same user on the robot, over a local socket, and only once. The terminal script reads it from there and passes it straight to the command that saves the profile.
- Studio never writes it to disk and never logs it. The password field is cleared right after sending.
- Without that handoff (older flow, or a script started by hand without the one-time code) the script asks for both passwords in the terminal: first the Wi-Fi password, then the robot password.

The saved profile has autoconnect on, priority 10 and Wi-Fi power saving off (`powersave 2`). Undo, on the robot: `sudo nmcli connection delete "<network name>"` (the **Remove** button does the same for saved networks).

With **switch now and test**:

- The robot tries to join with a 45 s timeout. The job runs as a detached process on the robot, so it survives the ssh connection dropping.
- If it fails (wrong password, out of range), the robot removes the new profile and goes back to the network it was on before. You can then retry with the right password.
- The Ethernet cable is never touched, so a cable connection stays up.
- The robot writes the progress to `/run/turtlebot-studio-wifi.json`. The file holds no secrets (network name, state, IP, previous network).

If your computer was connected through the robot's hotspot, the connection drops when the robot switches. This is expected. Join your computer to the new network and press **Discover**. If the join failed, the robot returns to its previous network, which can take about 1.5 minutes.

Status 2026-10-24: tested only with a stub `nmcli` and in `--fake` mode, not yet on the real robot (see [Not verified yet](#not-verified-yet)).

### The Wi-Fi tab: Add to the robot (1.1, history)

Kept for reference. Version 1.1 behaviour, replaced by the section above in 1.2.

**Add <network> to the robot** opens a terminal window on your computer. There you type two secrets, and Studio never sees either: first the Wi-Fi password of that network, then the robot's `ubuntu` (sudo) password. (Corrected 2026-10-24: this line and the confirm dialog used to give the opposite order; the script asks for the Wi-Fi password first.) The robot stores a NetworkManager profile with priority 10, Wi-Fi power saving off and autoconnect on, and keeps its own hotspot as the fallback. Undo, on the robot: `sudo nmcli connection delete "<network name>"` (the **Remove** button does the same for saved networks). Networks that need a login page (captive portal) or WPA2-Enterprise are **not supported**. Known gap: option B offers to add `Students` even when the robot already has it saved. This flow was run for real on 2026-10-24 (see [Tested on the robot, evening](#evening-session-2026-10-24-home-wi-fi-and-supervised-motion)); the **Remove** flow has not been run for real yet.

**Network name box.** Above the Add button is an editable box, "Network name to add". It is filled in from the laptop's current Wi-Fi and follows the detection until you type in it. The Add button uses whatever the box contains, so check it before you press the button. On Windows 11, `netsh wlan show interfaces` hides the network name unless **Location services** are on ("Network shell commands need location permission"). Studio then falls back to the name of the Windows network profile of the Wi-Fi adapter, marks it as a guess and shows a note. A profile name is usually the network name but can differ, so correct the box if it is wrong.

### The setup wizard

It opens by itself on the first run, and from the **Setup wizard** button (Dashboard connection card and Tools tab) and from connection errors such as "key not set up". If a `settings.json` from an earlier version already has a robot address, the wizard is treated as done. **Skip setup** also marks it done.

| Step | What it does |
|---|---|
| 1 ssh present | Checks for the OpenSSH client. If missing: Windows, Settings, System, Optional features, OpenSSH Client; macOS has it; Linux `sudo apt install openssh-client` |
| 2 Robot address | **Discover**, or type the address; pick a reachable candidate |
| 3 Robot identity | Reads the robot's host key (`ssh-keyscan`) and shows its fingerprint. See below |
| 4 Key | Creates your key for this robot if it is missing and shows its path and fingerprint |
| 5 Key login | **Open terminal**: a terminal opens where you type the robot password once. Studio never sees it |
| 6 Test | Logs in with the key and shows the robot's hostname. Then **Connect** |

**Robot identity.** Every robot has its own host key. Studio only talks to robots whose key it trusts, so nobody can pose as your robot. The fingerprint is a short code for the key (`SHA256:...`).

- The AlfaisalX lab robot's key is built in. Studio then says "known robot" and no check is needed. You can switch the built-in key off in the settings.
- For any other TurtleBot 4, compare the fingerprint Studio shows with the one on the robot. On the robot (screen and keyboard, or an ssh session you already trust) run `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. If both match, tick the box, give the robot a label and press **Trust this robot**. If they differ, do not trust it and ask the lab maintainer.
- Trusted robots are listed in the settings, where you can remove them again.

The robot password is typed only in the terminal window that ssh itself opens, never in the Studio page.

### Settings

Tools, settings. The defaults make the lab robot work without changes; change them for another TurtleBot 4.

| Setting | Default | Meaning |
|---|---|---|
| `robot_hostname` | `turtlebot4` | Name used for discovery as `<name>.local` |
| `robot_user` | `ubuntu` | Login user on the robot |
| `hotspot_ssid` | `Turtlebot4` | Name of the robot's own hotspot (shown in the UI and used when joining it) |
| `hotspot_addr` | `10.42.0.1` | Robot address on its own hotspot |
| `cable_addr` | `192.168.185.3` | Robot address on the Ethernet cable (tried when your computer has a cable address) |
| key file | your `~/.ssh/turtlebot4_ed25519` if present, else one in the config folder | Private key used to log in |
| trusted robots | empty | Robot host keys you trusted in the wizard (key, label, date) |
| built-in lab key | on | Whether the AlfaisalX lab robot's key is trusted |

Studio writes all trusted keys into its own `known_hosts` file under the same alias, and ssh accepts any of them. An older single "trust a different robot key" setting is moved into the trusted list automatically.

### The Code tab

1. Press **New program** and pick a template (table below), or open an existing file.
2. Edit, then **Save to robot**. The save is atomic, keeps one `.bak` copy and warns if the file changed on the robot since you opened it. **Revert** reloads the robot's version.
3. **Save and Run** saves and starts the program. A program that moves the robot needs the motion confirmation. Output appears live; **Stop** ends the program.
4. In the editor, **Esc and Space do not trigger the e-stop** (you are typing). **Ctrl+Shift+E** triggers it everywhere, and the E-STOP button is always clickable.

### Templates

Files in `templates/`. All motion templates cap speed at 0.15 m/s and 1.0 rad/s, have a time limit, refuse to run while the robot is docked, stop on a `~/STOP` file, Ctrl+C or SIGTERM, hold still for 0.3 s of stale odometry and abort at 2 s, stop on a bump, and take `--dry-run` (check and print the plan, never move) and `--yes` (skip the "area clear?" question; needed when there is no terminal). From Studio leave `--yes` out: Studio asks you to confirm and sets `STUDIO_MOTION_CONFIRMED=1` for that run, which a template accepts only when there is no terminal to ask on. A copy saved on the robot from an earlier version of a template still needs `--yes`. Forward motion also uses a lidar stop.

| File | What it does | Moves? | Example arguments | Simulator result |
|---|---|---|---|---|
| `my_first_program.py` | Prints battery, dock state and position for 10 s | No | none | Not applicable |
| `read_lidar.py` | Reads the lidar and prints what it sees | No | none | Not applicable |
| `spin_in_place.py` | Turns on the spot | Yes | `--turns 1 --speed 0.5 --dry-run` | 1 turn: error 0.3 degrees |
| `drive_circle.py` | Drives a circle | Yes | `--radius 0.3 --laps 1 --dry-run` (negative laps = right) | Radius 0.30 m closes within 0.1 cm |
| `drive_forward_and_back.py` | Drives out and returns | Yes | `--distance 0.3 --dry-run` | 0.30 m returns within 0.2 cm |

The simulator results are from the offline tests (`tests/offline/test_studio_templates.py`), not from the real robot. `spin_in_place.py` and `drive_circle.py` (saved as `my_spin_in_place.py` and `my_drive_circle.py`) ran on the real robot on 2026-10-24, over Wi-Fi, with a person next to it and the motion confirmation ticked: spin turned 359 degrees in 14 s; the circle template drove the lap, but its closure figure is not valid (see the evening session below). The other motion templates have not run on the real robot.

Run logs and process ids are kept on the robot in `~/robot_code/logs/` (MAINTENANCE.md R15).

## Building the app

The single-file app is built with PyInstaller. It cannot cross-compile, so build on the system you want the file for.

```
pip install pyinstaller==6.20.0
python packaging/build.py            # build; output in packaging/dist (git-ignored)
python packaging/build.py --smoke    # build, then start the binary with --fake and check that it answers
```

Run these from `TurtleBot/tools/studio/`. On macOS and Linux build the same way on that system. The GitHub Actions workflow `.github/workflows/turtlebot-studio-build.yml` builds all three systems when a tag `studio-v*` is pushed or when started by hand, runs the offline tests and the smoke test, and uploads one artifact per system. There is no release step yet: download the files from the run's artifacts.

From 1.3, `python packaging/build.py --smoke --installer` also builds the Windows installer `packaging/dist/TurtleBotStudio-Setup-<version>.exe` from `packaging/installer.nsi`. It needs NSIS 3 (`makensis`): on PATH, in `Program Files (x86)\NSIS`, or in the electron-builder cache. The smoke test also checks the single-instance start and a clean quit. The workflow installs NSIS with `choco install nsis -y` on Windows and uploads the setup file, the macOS zip, and the Linux binary with `install-linux.sh`.

Update 2026-11-12: version 2.1 was built with `python packaging/build.py --smoke` only (no `--installer`, because NSIS is not installed on the build machine). `--installer` needs NSIS 3.

### Building the interface (2.0)

The interface source is in `ui/`. You need Node 22 only for this step. Students do not need it, because `web/v2/` is committed.

```
cd TurtleBot/tools/studio/ui
npm ci               # exact versions from package-lock.json
npm run lint
npm run typecheck
npm test             # vitest
npm run build        # writes ../web/v2/ (emptied first)
npm run dev          # development server on http://localhost:5173/v2/?token=... (proxies /api to Studio)
```

The build is deterministic: two builds give identical files. CI rebuilds the interface and fails if `web/v2/` differs from what is committed, so commit `web/v2/` together with any change in `ui/`. After the interface build, build the app as above with `python packaging/build.py --smoke --installer`. The smoke test also checks that `/` serves the 2.0 interface and `/classic/` the 1.3 one. The installer is `TurtleBotStudio-Setup-2.0.exe`. PyInstaller already bundles `web/` recursively, so `web/v2` is included; the build warns if `web/v2/index.html` is missing.

## Tested on the robot 2026-10-24

Laptop time about 00:45 to 01:15 (UTC+3), over the Ethernet cable, robot docked, **no motion**. The robot's clock was wrong (year 2024), as expected.

Verified:

- Discover found the cable candidate (IPv6 link-local) reachable in 13 ms; the hotspot and `turtlebot4.local` were not reachable from there, as expected. Connect took 7.2 s; the helper reported ROS 2 Jazzy with Fast DDS.
- Status at 1 Hz with real values: battery 96 to 99 %, docked, odometry 20 Hz with age 0.02 s, lidar 7.9 Hz (the motor was still running from an earlier manual start), the robot in access-point mode, the addresses of `eth0`, `usb0` and `wlan0`, power saving for `Students` shown as `disable`, clock year 2024 not synchronised.
- Topics: 133 entries (including hidden ones) listed in 74 ms; `/odom` watched at 2 Hz and unwatched.
- Files and programs: a test script synced to `~/robot_code/studio_test` (dry run, then upload, 0.9 s), listed with sha1, run with a live log, stopped (SIGINT) and reported as exited. A motion run without the confirmation was refused.
- Health check: 13 checks, only "robot clock" failed (expected).
- E-STOP through the API and through the UI button: the wheels were disabled, the red banner showed and all steps reported ok. Release through the confirm dialog enabled the wheels again, cleared the banner and removed `~/STOP`. Three on/off cycles in total (command line once, API once, UI once).
- Cleanup: the test folder and test logs were removed from the robot. The empty folder `~/robot_code/logs/` remains (R15).

### Studio 1.1 (also 2026-10-24, laptop time about 01:30 to 03:00, over the cable, robot docked, no motion)

- The catalog (21 entries) and the Wi-Fi information call (hotspot active; `Students` saved with priority 10 and power saving `disable`) worked; the `describe` call worked.
- Two templates were written to `~/robot_code/studio_test`. `my_first_program.py` ran without confirmation and printed battery 99 %, docked yes and the position each second, exit 0. `spin_in_place.py` was refused without the confirmation; with confirmation and `--dry-run` it printed "docked: True ... dry run: all checks done, nothing was sent to /cmd_vel", exit 0.
- Battery showed charging, 0.57 A, while docked. The test files were removed afterwards.
- A leftover empty log from an earlier Studio run of `drive_test.py` (robot time 2024-10-28) was found and left in place.
- Observation: during `my_first_program.py` at idle on the dock, `/odom` age reached 1.75 s once, a base stall without motion (see ROADMAP TB-25).

Four bugs found and fixed during the first test (version 1.0):

1. The robot-side helper used the multi-threaded rclpy executor and took 97 % of one Pi core. With the single-threaded executor it takes about 23 % of one core (about 6 % of the Pi's total) at status 1 Hz. The target was 10 %, so it was **not met**; the subscriptions to `/odom`, `/wheel_status` and `/scan` alone cost about 11 %.
2. The Create 3 `/e_stop` service answers `success=False` with an empty message even when it works (firmware `I.0.0.FastDDS`). The helper now confirms from `wheels_enabled` in `/wheel_status`.
3. On browser windows narrower than about 900 px the E-STOP button was off-screen. The header now wraps and the E-STOP comes first, full width.
4. A wrong hint "lidar off while docked" was shown when the lidar was running.

Offline tests: `tests/offline/test_studio_bridge.py` (74 checks pass; 2 are POSIX-only and skipped on Windows) and `tests/offline/test_studio_desktop.py` (about 100 checks pass).

### Evening session 2026-10-24: home Wi-Fi and supervised motion

Laptop time from about 04:26 (UTC+3); robot clock correct from about 04:50. Facts are measured on the real robot unless marked as a hypothesis. Change record: MAINTENANCE.md R16 and its runtime table.

Verified:

- **Add to the robot** worked for a home test network with "Switch now" ticked. The robot joined at once (5 GHz, signal 61 %, -60 dBm), and `connection successfully activated` was printed. One `sudo` password typo was retried inside the terminal window. The saved file is root-only (mode 600) with autoconnect on, priority 10 and power saving off.
- After the cable was unplugged, **Discover** found `turtlebot4.local` over Wi-Fi in 233 ms (mDNS works on that home network); the cable and hotspot candidates answered "No answer", as expected. Studio ran over Wi-Fi only; the dashboard stayed live.
- **Undock** and **Dock** through the Dashboard both reported "succeeded (status 4)".
- Programs from the Code tab (**Save and Run**) with the motion confirmation ticked: `my_spin_in_place.py --turns 1 --yes` and `my_drive_circle.py --radius 0.3 --yes`. The first spin was aborted by the program's own safety check ("odometry is stale (none for 2.0 s)") after an `/odom` gap of 7.81 s; the robot stopped as designed. The second spin finished ("turned 359 degrees in total (odometry)", 14 s). The circle template finished in about 22 s. Its message "ended 17.3 cm from the start" is **not valid**: the robot drove over the dock edge and was moved by hand during the lap.
- Timing: `/odom` gaps in these runs were the Create 3 base stalling, not Wi-Fi (no errors or drops, steady signal). Recordings: `tests/logs/2026-10-24_timing_wifi_before_base_restart.jsonl.gz`, `tests/logs/2026-10-24_timing_wifi_after_base_restart.jsonl.gz`, and the program run logs in `tests/logs/2026-10-24_studio_motion_runs.log`. Analysis: [ROADMAP.md, TB-25](../../ROADMAP.md#tb-25-find-why-the-create-3-base-stalls-when-it-starts-moving) and [MAINTENANCE.md, /odom finding](../../MAINTENANCE.md#update-2026-10-24-evening-over-wi-fi).
- The test programs, their `.bak` copies and the run logs were removed from the robot afterwards. `~/robot_code/logs` stays (R15).

Bugs found and fixed in the code during this session (offline test `tests/offline/test_studio_desktop.py`: 0 failures after the changes):

1. Windows 11 hid the Wi-Fi name (Location services off), so Studio said "not on Wi-Fi" while the laptop was on Wi-Fi. Fixed with the profile-name fallback and the editable "Network name to add" box described above.
2. On Windows the Add and Remove terminal window closed at once: the launcher passed `stdin=DEVNULL`, so PowerShell `-NoExit` read end-of-input and exited. Fixed: on Windows no standard handles are passed (POSIX keeps `stdin=DEVNULL`).
3. Add and Remove always failed with "base64: invalid input / bad arguments": `bash <(script) studio-script <args>` makes bash set `$0` to the script file, so the placeholder `studio-script` became `$1`. Fixed by removing the placeholder; the test now checks that `$1` is the network name. Checked on the robot with no input: the script printed the right name and stopped at the password check, "Nothing was changed".
4. The confirm dialog gave the wrong password order (see above). Fixed.

Known gaps seen, not fixed:

- In a narrow window (about 800 px) the confirm dialogs overflow past the right edge.
- **Save and Run** writes a `.bak` copy even when the file is unchanged, so deleting a program leaves `<name>.py.bak` on the robot.
- The **Remove** flow is still not run for real.

Update 2026-10-24 (1.2): the narrow-window dialog overflow is fixed (dialogs now fit narrow windows). The other gaps remain, see [Known gaps](#known-gaps).

## Tested on the robot 2026-11-14 (2.1)

Real-robot test of Studio 2.1, 22:22 to 22:32 (UTC+3). Robot docked the whole time and never driven. Home Wi-Fi, `ubuntu@192.168.100.31`. Studio ran from source (`studio.py --no-browser --host-override`). The steps were driven through Studio's own API (`/api/connect`, `/api/bridge`, `/api/map/live.png`, `/api/maps/preview.png`, `/api/maps/download`), not by clicking in the browser.

Passed:

- Connect; `mapping_status` idle with the scripts found; `maps_list` (`home`, `home_v1`); `routes_list` (current `home`); `trip_status` (menu running, no mission, no navigation stack).
- `menu_get` (checker found, file valid); `menu_check` rejects a 25-character label ("the longest is 17"); `menu_put` of the same text (written atomically, `menu.yaml.bak` kept); `route_set_current` to the same route `home` (a real atomic link replace).
- Mapping, run twice, both passed: `mapping_start` went from starting to mapping in 6 to 10 s; the live map PNG came from `/api/map/live.png` (about 560 to 600 bytes, a tiny map because the robot is on the dock); `mapping_save` of `studio_check_20261114` returned to mapping with `last_saved` set (about 18 s); `mapping_stop` reached idle in 4 s; the map preview PNG; the map download (a zip of about 36 KB); `map_rename`; `map_delete` was refused without confirm, then removed all four files with confirm. The test map is gone; only `home` and `home_v1` remain.

Bug found and fixed. In the first run `mapping_start` was refused once with "A navigation stack is running (delivery_stack.launch.py)" although none was running (`trip_status` said false one second earlier and nothing was found afterwards). Cause: the process check used `pgrep -f <launch file name>`, which also matches any other process whose command line only mentions the name (for example another login's shell or log command). Fix in `robot_bridge.py`: new `probe_regex()`; a `*.launch.py` pattern now counts only as `ros2 launch .*<name>`, other patterns are unchanged. New checks in `tests/offline/test_studio_mapping.py`: the real launcher matches; shell, grep, tail and pgrep command lines that mention the name do not. The second mapping run on the robot used the fixed check and passed.

Side effect: `start_stack.sh map` (called by Studio's mapping start) stops the OAK-D camera container until the next reboot, as documented for `start_stack.sh`.

Still not verified: mapping while driving (a real map of a room or the campus, with a person next to the robot and the controller), the Routes upload over real ssh, saving a changed menu file and then the menu on the robot's screen, the 2.1 installer on a clean computer, and the macOS and Linux builds.

## Not verified yet

Updated 2026-10-24, evening: the items "Add to the robot", "Connections over Wi-Fi", "Code tab in a real browser", "Undock and Dock and motion programs through Studio" and "motion templates on the real robot" were verified in the session above and are no longer open (earlier text kept below where still true). Motion was checked only for `spin_in_place` and `drive_circle`.

- The **Open terminal**, **Set up key login** and **Open in VS Code** buttons (they open windows on your computer).
- The **Remove** Wi-Fi flow (it changes the robot's saved networks) and joining the hotspot from Studio. (**Add to the robot** and laptop Wi-Fi detection were verified on 2026-10-24, evening.)
- The motion templates other than `spin_in_place` and `drive_circle` on the real robot (only the simulator and `--dry-run` were run for them).
- macOS and Linux (only Windows was used), and discovery on other computers.
- Connections over the robot's hotspot and over `Students` (the cable and a home test network have been used).
- Stopping a move with E-STOP while the robot is driving (E-STOP was only tested docked).
- Runs that keep going on the robot after the connection drops (the POSIX path).
- The GitHub Actions run on Linux (the workflow runs both offline test files and `node --check`; no run seen yet).
- The CPU target of 10 % for the robot-side helper (23 % of one core measured).

Added for 1.2 (2026-10-24):

- The new Wi-Fi join flow on the real robot: the secret handoff socket, the `sudo setsid` join job and the fallback to the previous network have run only in tests with a stub `nmcli` and in `--fake` mode.
- `ssh-keyscan` and the test login against a real robot.
- The macOS and Linux builds and the GitHub Actions run.
- The `.exe` on a clean Windows PC without OpenSSH.
- WPA2-enterprise networks are not supported.

Verified on 2026-10-24: the offline tests pass (desktop, bridge, templates, setup, pure). The Windows `.exe` (7.8 MB) was built locally and passed `build.py --smoke`. In `--fake` mode the wizard ran all six steps and a Wi-Fi join showed the new address, with the Wi-Fi password not found in the config folder, the log or the console output.

Added for 1.3 (2026-10-24):

- **Search the whole network**, the automatic reconnect and the update check on real networks. The sweep parsers, the reconnect and the update check ran only against test data, the simulated robot and a local test server; `version.json` returns 404 on GitHub until it is pushed.
- The macOS `.app`, the Linux `install-linux.sh` and the CI jobs.
- What programs on the robot do when the ssh link drops and Studio reconnects.

Verified on 2026-10-25: all six offline test files pass (desktop 140, bridge 112, templates 171, setup 135, upgrades 106, window 69). The installer was built locally and installed silently into a test folder (Start menu and desktop shortcuts, Apps entry, version 1.3). The installed app opened its own Edge app window and stopped by itself 47 s after that window was closed. The silent uninstall removed the program, the shortcuts and the Apps entry and kept the settings folder.

Added for 2.0 (2026-10-30). All of these ran only in tests and in the simulated robot:

- **Real driving and the watchdog stop on the Create 3.** Publishing `TwistStamped` on `/cmd_vel`, the robot creeping at 0.15 m/s, stopping on key release, and stopping within about 0.3 s when the network is cut.
- **Real scan and pose decoding.** The accessors `RosReal.scan_data`, `pose_data`, `publish_cmd` and `is_docked`, the lidar frame and yaw, and `/dock_status` arriving so that arming is not refused as "state not known".
- **Journal permissions and unit names.** Whether the `ubuntu` account can run `journalctl` without sudo, and whether `turtlebot4.service` and the other allow-listed units exist on the robot.
- **Reconnect while armed.** That a lost link while driving disarms and the robot stops, and that nothing is re-armed after the reconnect.
- **Odometry stalls (TB-25) during driving**, and behaviour over a slow link (scan events of about 3 KB at 4 Hz).
- **Battery rules** (arming refused below 10 %, disarm below 8 %) with the real battery percentage.
- **The macOS and Linux builds, and the CI run.** The workflow now also builds the interface and checks `web/v2`; no run seen yet. `web/v2/` and `ui/` must be committed before the CI check can pass.
- Safari and Firefox (the end-to-end test uses Chromium-based browsers only) and tablet width (768 px).
- The robot checklist for these items is the file "TurtleBot Studio robot test checklist 2026-10-25" (section "Studio 2.0 additions"), kept by the lab maintainer outside the repository.

### Studio 2.1, read-only check on the real robot (2026-11-12, about 03:00, home Wi-Fi, robot docked, nothing started or changed)

Studio 2.1 from source connected to the real robot and answered correctly: `mapping_status` idle with the scripts found; `maps_list` showed `home` and `home_v1` with the right sizes and files; the preview of `home` came back as a PNG; `routes_list` showed `home` (valid, 4 outbound and 3 inbound waypoints, as in its route.yaml) with `current -> home`; `trip_status` found the running menu (real pgrep detection) and the last menu.log lines; `menu_get` reported no menu file and the checker missing (not deployed yet). After disconnecting no bridge process was left and nothing on the robot had changed. Mapping, saving, stopping, map streams, route changes, uploads and menu saves were NOT run on the real robot.

### Studio 2.1, second read-only check on the real robot (2026-11-14, about 15:50, home Wi-Fi, robot docked, nothing started or changed)

With no SLAM running: `pose_on` and `map_on` on the real robot created the `/map` and `/pose` subscriptions on the bridge's one ROS node with no error (real rclpy, Python 3.12, Jazzy); pose events carried the map pose with `source: "odom"` as designed; no map events came (nothing publishes `/map` without SLAM). `menu_get` ran the menu checker deployed on 2026-11-14 through the bridge: `checker_ok` true and the robot's current menu file valid. No bridge process was left afterwards.

Offline on 2026-11-14 the bridge's script runner ran the real `save_map.sh` (four files written, an existing map refused without `--force`, `--force` overwrites) and the real `stop_stack.sh` (nothing running: exit 0) with stand-ins for `ros2` and `pgrep`, using Git Bash on Windows. That checks the runner and the scripts' exit codes and messages, not ROS.

### Studio 2.1 (added 2026-11-12)

Everything in 2.1 ran only in tests and in the simulated robot. Not verified on the real robot:

- `start_stack.sh map`, `save_map.sh` and `stop_stack.sh` run from the bridge (processes, output, timing, the 2 s probe that notices a mapping started or ended outside Studio).
- The `/map` and `/pose` data with the real slam_toolbox: data decode, CPU cost, and the map pose source "slam" (creating the subscriptions on the real robot was checked on 2026-11-14, without SLAM). Whether slam_toolbox on this robot publishes `/pose` is not checked: without it the robot is drawn at its odometry pose. The odometry used to move the slam pose forward is the one at the moment the pose arrives, not at the scan time (a few centimetres off while driving).
- The map pose composition (slam_toolbox pose moved forward by the odometry) and the lidar overlay on the real map.
- The tar download of real maps (the real `.posegraph` and `.data` files are several MB). (Update 2026-11-14: the download is a zip, not a tar; a zip of about 36 KB for a tiny docked map was fetched on the real robot. A large map from driving is not verified.)
- The `current` link replace with a real symbolic link: only the fake fallback ran, on Windows. *Update 2026-11-28:* the real link replace now runs on Linux in CI (`test_studio_routes_unit.py`, offline tests on GitHub) and in WSL Ubuntu; it has not run on the robot itself.
- `pgrep` detection of the menu, the mission and the navigation and mapping stacks.
- The route upload over real ssh.
- The menu checker on the robot ran through Studio on 2026-11-14 (read-only, `menu_get`). Saving a menu from Studio on the robot is not verified.
- The whole Robot menu flow: save, `menu.yaml.bak`, and the robot picking up the new menu.
- No 2.1 Windows installer exists yet (NSIS missing), so installing 2.1 is untested. (Update 2026-11-14: the installer is built, but running it, on a clean computer, is still untested.)
- Update 2026-11-14: `start_stack.sh map`, `save_map.sh` and `stop_stack.sh` from the bridge, the live map PNG, map preview, zip download, rename, delete, `menu_check`, `menu_put` (same text) and the `current` link replace (same route) passed on the real robot, docked; see [Tested on the robot 2026-11-14 (2.1)](#tested-on-the-robot-2026-11-14-21). Still open: mapping while driving, the route upload over ssh, saving a changed menu, the robot's screen picking it up, the installer on a clean computer, macOS and Linux.

## Known gaps

- No version check or update function yet, and no "copy diagnostics" button. (Done in 1.3.)
- **Save** writes a `.bak` copy even when the file is unchanged. (Fixed in 1.3.)
- The installer and the app are not code-signed, so Windows SmartScreen and macOS Gatekeeper warn on the first start.
- E-STOP during a move is untested.
- The **Remove** Wi-Fi flow has not run for real.
- (2.1, added 2026-11-14) Maps and route folders whose names do not follow the name rule (letters, digits, `-`, `_`, up to 48 characters) are not listed on the Maps screen, and such a route cannot be made current from Studio. Rename them on the robot.
- (2.1, added 2026-11-14) "Saved ... ago" uses the robot's clock against this computer's clock; a wrong robot clock shows a wrong age.
- (2.1, added 2026-11-14) The map canvas draws no trail of the robot's path (the Live screen has one).

## Technical details

The rest of this file is the technical README.

TurtleBot Studio is a local web application for the lab TurtleBot 4. A small Python program on your computer
(`studio.py`) serves a browser interface and talks to the robot over one SSH connection. Nothing is installed on
the robot: the robot-side helper (`robot_bridge.py`) is streamed over SSH when you connect and ends when you
disconnect.

## Requirements

| Where | Needs |
|---|---|
| Computer | Python 3.10 or newer (standard library only, no `pip install`), the OpenSSH client (`ssh`, `ssh-keygen`), a web browser |
| Windows | OpenSSH Client (an optional Windows feature, normally present: `C:\Windows\System32\OpenSSH\ssh.exe`) |
| macOS / Linux | `ssh` and `ssh-keygen` (normally preinstalled); a terminal program for the "Open terminal" button |
| Robot | TurtleBot 4 (Ubuntu 24.04, ROS 2 Jazzy), reachable on the network. The user `ubuntu` with key login (the app can help set it up) |
| Optional | VS Code with the `code` command on the PATH, for "Open in VS Code" |

## Start it

```
cd TurtleBot/tools/studio
python studio.py                      # Windows: py studio.py
```

The program prints an address like `http://127.0.0.1:8765/?token=...` and opens it in your browser. Keep the
address private: the token in it is what authorises the page. Press Ctrl+C in the terminal to stop (the app
asks the robot-side helper to exit first, then ends SSH).

Options:

| Option | Meaning |
|---|---|
| `--port N` | Port on 127.0.0.1 (default 8765; if it is busy the next free port is used) |
| `--no-browser` | Do not open the browser |
| `--host-override ADDR` | Use this robot address instead of discovery |
| `--fake` | Run `robot_bridge.py --fake` on this computer instead of SSH: a simulated robot for demos, UI work and tests (no robot, no ROS). "Robot files" are then a folder under the config directory |
| `--exit-when-closed` / `--stay-open` | From 1.3: stop, or keep running, about 45 s after the last Studio window closes. The installed app stops by default; run from source it stays open |
| `--version` | Print the version and exit |

Typical first session: press Discover, then Connect. If the app says "key not set up", use Tools, "Set up key
login": a terminal opens, you type the robot password there (the app never sees it), and the public key is
added to the robot. Then press Connect again.

## Architecture

*Updated 2026-11-28.* The full design, with diagrams of the parts and of each flow (connect, run a program, E-STOP, mapping, menu), is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Which file holds what: [docs/CODE-MAP.md](docs/CODE-MAP.md). The Python source is in `desktop/` and `bridge/`; `bundle.py` joins it into `studio.py` and `robot_bridge.py` ([ADR-0008](docs/adr/0008-small-source-modules-joined-into-single-files.md)). The overview below is from 2.0 and still holds.

*Added 2026-11-28.* Design records and test strategy: the [architecture decision records](docs/adr/README.md) explain why the main choices were made (one ROS participant, the streamed bridge, mapping through the delivery scripts, maps as PNG, the robot-owned menu checker, atomic writes, the simulated robot); [docs/TESTING.md](docs/TESTING.md) describes every test layer, how to run it and how to measure coverage; [docs/README.md](docs/README.md) lists all Studio guides; the whole TurtleBot system is in [../../ARCHITECTURE.md](../../ARCHITECTURE.md).

```
 Browser: 2.0 interface (web/v2, built from ui/) at "/"; 1.3 interface (web/index.html, app.js, style.css) at "/classic/"
    |  HTTP + JSON (POST), Server-Sent Events (GET /api/events)
    |  127.0.0.1 only, header X-Studio-Token, Host/Origin checks
    v
 studio.py (this computer)
    |-- Bus:       latest conn/status + last 200 log lines, fan-out to every SSE client (heartbeat 15 s)
    |-- Bridge:    ONE long-lived process, JSON lines on stdin/stdout, request/reply matched by id
    |-- Discovery: probes candidate addresses in parallel threads (TCP port 22), under about 4 s
    |-- Sync:      tar stream over ssh (Python tarfile on this side, tar on the robot)
    |-- Terminal / key setup / VS Code helpers (open a system terminal or VS Code)
    |
    |  ssh -T -o BatchMode=yes ... ubuntu@<robot>  "<BOOT>"        (or, with --fake, a local python process)
    v
 robot_bridge.py (streamed to the robot's python3 at connect time; stdlib + rclpy)
    |-- ROS 2 subscriptions/services/actions, system and network status, program runs (detached),
        e-stop, undock/dock, lidar motor
```

New in 2.0 (all through the same single bridge, no new ROS participant). The commands are sent with `POST /api/bridge {cmd, ...}`; events arrive on `/api/events`.

| Bridge command | Reply and events |
|---|---|
| `scan_on {hz 1-10 (4), max_points 90-720 (360)}`, `scan_off` | `scan` events: `frame`, `angle_min`, `angle_inc`, `range_max`, `ranges` (metres, null for no return); 0 = straight ahead, counter-clockwise positive. Sent only while a scan under 2 s old exists (no events while the lidar is off) |
| `pose_on {hz 1-20 (10)}`, `pose_off` | `pose` events: `x`, `y`, `yaw`, `vx`, `wz` (odometry frame) |
| `teleop_arm {on}` | Arms or disarms. Refusals come back with `ok:false` and an error text. A `teleop` event `{armed, reason}` on every change |
| `teleop {vx, wz, seq}` | Only while armed. Values are clamped. Watchdog 0.3 s |
| `journal {unit, lines, grep, since}` | `{ok, lines, count, ...}` or `{ok:false, error, permission?}`. Allow-listed units only: `turtlebot4.service`, `NetworkManager.service`, `ssh.service`, `systemd-timesyncd.service`, `chrony.service`. Runs `journalctl` without sudo; `grep` is applied by the bridge and never passed to `journalctl` |

New Studio endpoints in 2.0:

| Endpoint | Content |
|---|---|
| `GET /api/history?minutes=15` | Time series at 1 Hz (battery, voltage, current, speed, odometry and scan rate, CPU, temperature, Wi-Fi). 1 to 30 minutes, kept in memory |
| `GET /api/alerts?since=<id>` | Alerts `{id, t, severity, code, text}`; also pushed as `alert` events. Saved in `events.jsonl` |
| `GET` and `POST /api/teleop_limits` | The driving limits (`linear`, `angular`) and the caps (`max_linear` 0.30, `max_angular` 1.20) |
| `GET /`, `/v2/...`, `/classic/` | The interfaces. The token handling is unchanged |

The `status` event gains `teleop: {armed, max_linear, max_angular}`. The bridge VERSION stays "1".

Protocol and endpoint details are in the TurtleBot Studio interface spec (ROADMAP TB-27). In short: the bridge
reads JSON command lines (`{"id":1,"cmd":"ping"}`) and writes one `reply` per command plus unsolicited events
(`hello`, `status`, `msg`, `run_output`, `run_exit`, `action`); the desktop passes every event to the browser
unchanged and adds `conn`, `discover`, `sync` and `log` events.

Source layout:

| File | Content |
|---|---|
| `studio.py` | Entry point and the whole desktop backend: pure helpers (ssh arguments, parsers, sync planning), bridge manager, discovery, sync, HTTP server |
| `robot_bridge.py` | Robot side (separate document) |
| `web/` | The 1.3 browser interface (plain HTML/CSS/JS, no external assets, works offline). Served at `/classic/` from 2.0 |
| `ui/` | Source of the 2.0 interface (React, TypeScript, Vite). `ui/src/api/` has the typed client and the types of every endpoint and event; `state/` the store fed by the event stream; `screens/` one folder per screen; `components/` shared parts; `features/` driving and the command list |
| `web/v2/` | Build output of `ui/` (committed, served at `/` and `/v2/...`). Do not edit by hand |
| `../../tests/offline/test_studio_desktop.py` | Offline tests of this backend |
| `../../tests/offline/test_studio_v2_backend.py` | Offline tests of the 2.0 bridge commands and endpoints |
| `../../tests/offline/test_studio_e2e.py` | End-to-end browser test of the 2.0 interface (Playwright) |

## Security model

- The server binds to 127.0.0.1 only. Every `/api` request needs the random per-launch token (header
  `X-Studio-Token`; the event stream accepts `?token=` because browsers cannot set headers on it). Requests
  whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` are refused (DNS-rebinding guard), and a POST
  with a foreign `Origin` is refused.
- The robot (ssh and sudo) password is never stored, requested, logged or sent by the app. Password login
  happens only inside a system terminal that runs `ssh` itself ("Set up key login", Wi-Fi join).
- Since 1.2 the one secret Studio handles is the Wi-Fi password when you join a network. It goes once through
  the existing ssh link into the robot helper's memory (at most 3 minutes), is handed once to a process of the
  same user over a local socket, and is never written to disk by Studio, never logged and never put in
  command-line arguments or environment variables. The status file `/run/turtlebot-studio-wifi.json` holds no secrets.
- Every ssh call checks the robot's host key: `HostKeyAlias=turtlebot4-lab`, `StrictHostKeyChecking=yes` and
  the app's own `known_hosts` file in the config directory. Since 1.2 that file holds a list of trusted keys:
  the built-in AlfaisalX lab robot key (can be switched off) plus every robot you trusted in the wizard after
  comparing fingerprints. A robot whose key is not in the list is refused. Host keys are public information.
  (Before 1.2 only one key was pinned.)
- Key login uses your existing `~/.ssh/turtlebot4_ed25519` if present, otherwise a key the app creates in the
  config directory (no passphrase, used only for this robot).
- Admin rights (sudo) are never used by the app.
- Motion programs need an explicit confirmation in the interface; the robot side refuses to start a motion
  program without `confirmed`, and while the `~/STOP` file exists. The E-stop button works through the bridge
  and, if that fails, through a separate one-shot SSH command.
- Sync never deletes anything unless you ask for it, preview it with a dry run and confirm. Files are
  extracted without links or paths outside the target folder.
- "Open in VS Code" edits `~/.ssh/config` only after you confirm a preview: it appends one block between the
  marker lines `# >>> TurtleBot Studio >>>` and `# <<< TurtleBot Studio <<<` (a backup `config.studio-backup`
  is made first) and never touches other lines.

## Config directory

| System | Path |
|---|---|
| Windows | `%APPDATA%\TurtleBotStudio` |
| macOS | `~/Library/Application Support/TurtleBotStudio` |
| Linux | `~/.config/turtlebot-studio` |

Contents: `settings.json` (last host, key path, local and remote folder, extra motion files, trusted key; from 1.2 also the settings above and the trusted robots),
`known_hosts` (the trusted keys), `id_ed25519` and `.pub` (only if the app created a key), `studio.log` (no
tokens, no passwords). Deleting the folder resets the app.

From 2.0 also: `events.jsonl` (the alerts shown in the Events drawer, one JSON object per line; at 1 MB it is renamed to `events.jsonl.old` and one old file is kept) and the settings `ui` (`v2` or `classic`), `teleop_linear` and `teleop_angular` (the driving limits).

From 1.3 also: `instance.json` while Studio runs (process id, port and the session token, so a second start can open the running copy; removed on exit; the folder belongs to your user) and `window/` (the browser profile of Studio's app window).

## Troubleshooting

| Message / symptom | Cause and fix |
|---|---|
| "ssh not found" | Install the OpenSSH client (Windows: Settings, Optional features; Linux: `sudo apt install openssh-client`) |
| "key not set up" | The robot does not know your key yet: Tools, Set up key login, type the password in the terminal that opens, press Connect again |
| "robot key does not match the pinned key" | Different robot, reinstalled robot, or someone in the middle. Ask the lab maintainer. If it is another TurtleBot, add its key in Settings |
| "robot not reachable" | No route or the robot is off. Check the cable or Wi-Fi, press Discover, or type the address. On a cable link without DHCP only the IPv6 link-local address works unless the computer has a 192.168.185.x address. You can also read the address on the screen on the robot's front panel and type it in. With no known Wi-Fi in range, join your computer to the robot's own hotspot `Turtlebot4` (robot at `10.42.0.1`) |
| Discover finds nothing | The robot hotspot "Turtlebot4" needs your computer on that Wi-Fi (robot is 10.42.0.1). `turtlebot4.local` only resolves where mDNS works |
| Port in use | Another copy is running: close it or use `--port` |
| Page says the interface files are missing | `web/index.html` was not found next to `studio.py` |
| Programs stop when odometry pauses | Known base behaviour (TB-15); the example programs hold still through short pauses |

The log (Tools, app log in the interface, or `studio.log`) shows the last SSH error lines.

## Limitations

- One robot connection at a time; no automatic reconnect (press Connect; the last address is remembered).
- Programs started from the app keep running if the connection drops; stop them from the Programs tab or use E-stop.
- Sync handles regular files only (no symlinks), skips `__pycache__`, `.git`, `logs/`, `*.pyc` and files over
  20 MB, and compares content with SHA-1 (robot side up to 2 MB, larger files by size).
- The fake mode simulates data only; it says nothing about real robot behaviour.
- Tested offline only. Behaviour with the real robot (timing, terminals, VS Code) must be checked on the lab
  robot by a person.
