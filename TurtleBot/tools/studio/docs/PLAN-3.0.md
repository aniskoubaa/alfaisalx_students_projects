# TurtleBot Studio 3.0: build plan and progress

Design: [DESIGN-3.0.md](DESIGN-3.0.md). Nothing here has been tried on the real robot unless a line says so.

## Progress

| Stage | State |
|---|---|
| 1. Foundation: shell, look, connect and status, map view, E-stop | Built 2026-12-28, tested with the simulated robot |
| 2. Plan: maps, draw, check, rehearse, upload | Built 2026-12-28, tested with the simulated robot |
| 3. Trip: live view, stop, start | Built 2026-12-28, tested with the simulated robot |
| 4. Record: checklist, history, go / no-go | Built 2026-12-28, tested with the simulated robot |
| 5. Learn: lessons, beginner mode, forms, plain errors | Built 2026-12-28, tested with the simulated robot |
| 6a. Move over: Drive | Built 2026-12-28, tested with the simulated robot |
| 6b. Move over: code, files, robot menu | Built 2026-12-28, tested with the simulated robot |
| 6c. Move over: maps, Wi-Fi, logs, settings, help and tools, topics, charts | Built 2026-12-29, tested with the simulated robot |
| 6d. Move over: setup wizard, Home, the Drive readouts, unread alerts | Built 2026-12-29, tested with the simulated robot |
| 7a. Extras: practice with no robot | Built 2026-12-30, tested with the simulated robot |
| 7b. Extras: ghost drive | Built 2026-12-30, tested with the simulated robot |
| 7c. Extras: phone page | Built 2026-12-31, tested with the simulated robot |
| 7d. Extras: click to relocate | Built 2026-12-31, tested offline only (the simulated robot has no live map outside mapping) |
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

## Trying what is built

Start Studio with the simulated robot (`python studio.py --fake`), then open `/v3/?token=<token>` in place of `/?token=<token>`. Studio itself still opens the 2.x interface.

## Before the first trip started from Studio on the real robot

Not tried on the robot: planning time and memory on the robot's computer, starting a trip, the wait for navigation, stopping a trip, and the log events. Order for the first try, with a person next to the robot:

1. Deploy the delivery package: `python TurtleBot/delivery/tools/deploy.py deploy`.
2. On the robot, a run that does not move: `python3 ~/robot_code/delivery/delivery_mission.py --route ~/robot_code/routes/current/route.yaml --dry-run`.
3. In Studio, Deliver: read the go / no-go list, start, then press Stop trip early, while the stop is easy to watch.
4. Try the E-stop during the wait for navigation: no trip may start after it.
5. After a trip that ends on the dock, stop navigation on the robot: `bash ~/robot_code/delivery/robot/stop_stack.sh`.

## Check on the robot before a release

E-stop, Release, trip start, program start and dock or undock changed on 2026-12-30 and have only met the simulated
robot. With a person next to the robot, wheels off the ground first:

1. E-stop, then Release: the motors are off, then on again. Release must not end up refused for no visible reason.
2. Press E-stop about 5 s after starting a trip: the robot does not drive, then or after Release.
3. Start a program that moves, then a second one: the second is refused.
4. Press Undock and E-stop at once: the robot does not undock after the stop.
5. Stop with Studio's robot link broken (the ssh fallback): a running trip is interrupted.
6. Run `motion_test.sh` and press Stop during the spin, then again during docking: the move ends and no next step
   starts. Do the same with `campaign.sh`.
7. Press Undock, then E-stop, then Release: the robot stays still. Release must not be refused when navigation is not
   running (the dock, undock and other motion cancel services have to answer).
8. Drive with a right-click menu opening while a key is held (2.x interface): the robot stops.
9. Cut the Wi-Fi, press Run on a moving program, restore it after half a minute: nothing starts.
10. Click to relocate, with navigation running and the robot still: open the map, **Set robot position**, click where
    the robot really is and set the heading. The robot does not move, the drawn robot and the lidar points then match
    the walls, and Studio says the position was confirmed. On the dock (lidar off) "not confirmed" is expected. Try it
    once during a trip: it must be refused.
11. Phone page: switch it on, allow Studio in the Windows firewall prompt, open the link on a phone on the same
    network, start a trip and watch the words change. Then switch it off: the link stops answering.

Also open: when the bridge has no ROS connection, Release needs the stop service to report success, which firmware
I.0.0 was recorded as not doing; the STOP file then stays until Studio reconnects. `examples/health_check.py` and
`ui/src/lib/motion.ts` do not list the `shape_*` programs as moving. Lab programs in other folders started while a
stop is being pressed are only caught if they check the STOP file.

## Left to do

- Stage 3, live position: the mission reports its position only at the start of a home trip, so a full trip shows the
  route and leg but no robot. A regular position event needs a change in `delivery/`.
- Stage 3: stop the navigation stack after a Studio trip that ends on the dock, as the front-panel menu does. Until then
  it keeps running: changing the route is refused and the next trip uses the same navigation.
- Stage 4: check the past trips list against the robot's own logs on the first real trips. A run refused before it set
  off shows no trip kind.
- Stage 5: nothing on these two screens has been tried on the real robot. First try, with a person next to the robot:
  Learn, step 2 (Run `sensor_report.py`, nothing moves), then step 3 (Undock), then step 4 with **Dry run first**, then
  **Run**, and press E-stop once while it turns.
- Stage 5: beginner mode is enforced by the 3.0 interface only. The 2.x interface and the bridge do not follow it.
- Stage 5: `health_check.py` mentions undocking in its code, so Studio treats it as moving: beginner mode refuses it on
  the dock, where it is most useful. Telling it apart needs a change in how moving programs are detected.
- Stage 5: programs run without a shell, so `~` in a typed value such as `--json ~/result.json` is not expanded.
- Stage 6a: driving, docking and undocking from the Drive screen have not been tried on the real robot. First try, with
  a person next to the robot and about 1 m clear: set **Top speed** low, arm, tap a key, let go; then hold a key and
  press Space; then arm again and switch to another window while driving.
- Stage 6a: manual driving has no stop for obstacles, hazards or old odometry, as in the current interface.
- Stage 6a: a trip started from the front panel while driving is already armed does not switch driving off; trips are
  looked for only when arming.
- Stage 6a: if the robot never reports the end of a dock or undock, arming stays refused until Studio reconnects.
- Stage 6a: the 0.15 m/s beginner limit is enforced by the 3.0 interface only; Studio and the bridge allow the saved
  limit. Outside beginner mode the limits are those of the current interface (up to 0.30 m/s and 1.2 rad/s).
- Stage 6b: nothing on the Code, Files and Robot menu screens has been tried on the real robot. First try, with a
  person next to the robot: open a file in **Code**, change a comment, **Save to robot**; in **Files**, **Preview upload**
  before **Upload changes**; in **Robot menu**, hide Help, save, look at the robot's screen, then show it again.
- Stage 6b: **Open in VS Code** has only been tested with pretend answers (no VS Code, no real ssh config). The folder
  window behind **Browse** has not been tried from the 3.0 screen.
- Stage 6b: menu entries with the robot's real checker over Wi-Fi, and copying a large folder, have not been tried.
- Stage 6b: the menu is not compared with the robot's file again just before saving, only after a new connection (as in
  the current interface; the robot keeps `menu.yaml.bak`).
- Stage 6b: with **delete** ticked, a file that appears in the robot's folder between the list shown and the upload is
  deleted without having been listed (as in the current interface; needs a change in `desktop/file_sync.py`). A real
  delete has not been run end to end: the browser test only cancels it.
- Stage 6b: the programs list has no **Edit** button that opens a file in the editor.
- Stage 6c, built: **Maps and routes, Build and save maps** (start, save, stop, clear error, follow robot, drive and
  dock, saved maps with preview, rename, download and delete); under **Robot**: **Wi-Fi**, **Logs**, **Settings**
  (with driving limits and trusted robots), **Help and tools** (terminal, key login, diagnostics, updates, VS Code,
  quit, app log, about), **Topics** and **Charts** (the alerts moved to their own tab in 6d), and the new-version banner.
- Stage 6c: nothing on these screens has been tried on the real robot, and the simulated robot cannot show a real
  mapping run, a real network change, a real journal or removing a saved network. First try, with a person next to the
  robot: **Build and save maps**, undock, **Start mapping**, drive a few metres, **Save map**, then **Stop mapping**.
  For **Wi-Fi**, have the Ethernet cable at hand before adding a network with **Switch the robot to it now**.
- Stage 6c: joining the hotspot, opening a terminal, key login, VS Code and the update check were not run from the
  new screens against a real computer setup.
- Stage 6d, built: **Robot, Setup** (the wizard, which opens by itself on a first run), **Robot, Status** (the Home
  screen's readings, health check and **Start lidar motor**, with dock and undock), the readouts, **Clear trail** and
  the driven path on **Drive**, and the unread-alert count in the top bar with its own **Alerts** tab.
- Stage 6d: nothing on these screens has been tried on the real robot, and the wizard has only run with the simulated
  robot (no real search, identity key, terminal window or login). First try, on a computer that has not used Studio:
  `python TurtleBot/tools/studio/studio.py`, then open `/v3/?token=<token>&wizard=1`; follow the six steps and type the
  robot password only in the terminal window. Then, undocked and with nothing moving, check **Status** and the Drive
  readouts against the robot, and press **Start lidar motor** if the lidar is off.
- Stage 6d: the wizard sends the robot's address with the key terminal request (`use_host`). The current interface does
  not, so its terminal logs in to the robot Studio connected to last, also when the wizard shows another address.
- Still only in the current interface (compared screen by screen, 2026-12-29):
  - **Drive:** turning the map with the robot (robot up / north up), distance rings, the compass, and the mark on the
    nearest obstacle.
  - **Programs:** **Edit code** on a program; a ready-made program's examples, how to stop it, its notes and docs
    link, and the text written in the file; arguments that have no field in its form (the Code screen takes them);
    clearing the shown output and switching off following new lines.
  - **Routes:** a saved route's waypoint count and save time in the list, **Check** a saved route, upload a planned
    route folder from this computer, and the menu / trip / navigation state with the last lines of `menu.log`.
  - **Everywhere:** the command list (Ctrl+K), the list of keyboard shortcuts (?), a theme that follows the computer
    (and `?theme=` / `?tab=` in the address), and the robot's Wi-Fi signal in the top bar (it is on **Status**).
  - **Connection:** choosing another robot while connected (3.0 asks for **Disconnect** first), and pressing
    **Connect** on a found address that did not answer.
- Stage 7a, built: **Practise with no robot** on the connection panel, offered while no robot is connected. A sample
  map and the simulated robot, for planning and rehearsing routes; the top bar says "Practice: simulated robot" and
  has **Leave practice**. Nothing is run, copied, written to a robot or driven.
- Stage 7a: practice needs Studio run from the source code, the whole repository folder and PyYAML. The installed
  app has no Python and does not carry the route tools, so it says why practice is not offered. Offering it there
  needs those tools and PyYAML inside the build (`packaging/`).
- Stage 7a: only the 3.0 interface has the button and the label. A 2.x window opened on a Studio that is in
  practice shows an ordinary connection to "practice robot"; runs, copies and drives are still refused.
- Stage 7a: maps and routes made in practice stay in `practice_home` in the Studio settings folder; nothing clears
  them or moves them to a robot.
- Stage 7b, built: with a built-in shape program's form open, a dotted **approximate** path on the map from where
  the robot is drawn. It sends nothing and does not look for obstacles. Programs that steer by sensors, and
  `campaign.sh` and `motion_test.sh`, say that no path is drawn.
- Stage 7b: the path has not been compared with the real robot's motion (drift, overshoot). It needs a robot
  position on the map; without one nothing is drawn. Delivery routes are drawn as before (straight lines between
  their points). Your own programs have no path.
- Stage 7c, built: **Deliver, Phone page**, off at every start. A read-only page on its own port behind a new secret
  link each time, showing one of: on its way out, at the door, coming back, waiting to start, no delivery running,
  unknown. It has not been opened from a real phone, and the campus network may keep devices from reaching each other.
- Stage 7d, built: **Set robot position** on the live map. Studio refuses it while a trip, a moving program, a dock
  or mapping is running or cannot be told, and cancels navigation goals before sending the position. The confirmation
  limits (0.75 m, 0.8 rad, 3 s) have not been compared with the real robot. Placing the point needs a mouse or touch.
- Stage 8 as above.
