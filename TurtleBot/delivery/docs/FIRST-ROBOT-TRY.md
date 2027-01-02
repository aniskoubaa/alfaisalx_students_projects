# First robot try after the stop fixes

One page for the first time the current code runs on the robot: deploy it, then try each way of stopping once. The full procedure for a campus trip is in [CAMPUS-TEST-PLAN.md](CAMPUS-TEST-PLAN.md); the manual is the [delivery README](../README.md).

Status: written on 2026-12-25. The stop rules below are tested offline only, **not on the real robot**.

## Before anything moves

- [ ] A clear floor, one person within reach of the robot the whole time, ready to press **B** on the controller or lift the robot.
- [ ] Robot on its dock, charged above 40 percent, **Ethernet cable out**.
- [ ] No `~/STOP` file on the robot (`ls ~/STOP` answers "No such file").
- [ ] The stack is started **only with the robot on the dock** (it assumes that is where it is). After any stack restart away from the dock, carry the robot to the dock and start the stack again. Since 2026-12-25 `start_stack.sh nav` asks `/dock_status` first and refuses (`Not on the dock` or `No dock status` on the screen) unless the base says it is docked; offline tested only.

## Deploy

From the repository root on the computer, with the robot's address from its screen:

```bash
python TurtleBot/delivery/tools/deploy.py deploy --host ubuntu@ADDRESS
python TurtleBot/delivery/tools/deploy.py status --host ubuntu@ADDRESS
```

`status` must show the new release as live and matching. To go back: the same command with `rollback`.

## Check the dock test first (added 2026-12-27)

The stack now starts only when `/dock_status` says docked. The check was tested with a fake `ros2`, not on the robot: if it gets no answer there, **no trip can start**.

| # | Do this | Expected | OK? |
|---|---|---|---|
| A | Robot on the dock: start a trip from the menu | the stack starts; `the robot is on the dock` in the trip's `menu_*.out` | |
| B | Stack stopped, robot off the dock: `bash ~/robot_code/delivery/robot/start_stack.sh nav --route-dir ~/robot_code/routes/current` | refuses with `Not on the dock` and starts nothing | |
| C | From Studio, run the template `spin_in_place.py` and confirm (needs a Studio built after 2.2.4, or Studio from source) | it spins; no `Run with --yes` | |
| D | Run `ros2 daemon stop`, then an own `.sh` entry whose only line is `ros2 topic list` | the screen says `Finished`, not `Running` (the `ros2` daemon it leaves does not count) | |

If A fails, go back with `deploy.py rollback` and keep the `menu_*.out`.

Also do check H (under "Emergency stop during a trip") before the first trip. Since 2027-01-02 a trip is refused with `EStop is on` when `/wheel_status` reads `wheels_enabled: false` on the dock. This relies on the record of 2026-10-24, where the docked robot read enabled again after each emergency stop release. If H reads `false` with no stop set, no trip can start: go back with `deploy.py rollback`.

## Stop cases, one trip each

Start each trip from the front-panel menu (`Go to food court`) unless the line says otherwise. Do them in order; stop at the first one that does not behave as written, and keep the logs.

Rows 1, 4 and 5 leave the robot away from the dock, and the menu then offers `Back to the lab` in place of `Go to food court`: use it (or carry the robot to the dock) before the next row.

| # | Do this | The robot must | The screen should show | OK? |
|---|---|---|---|---|
| 1 | Press button 2 just after the undock starts | stop, not drive on | `Stopped` | |
| 2 | Press button 2 halfway to the pickup | stop within a second or two | `Stopped` | |
| 3 | Menu: `Back to the lab` from where it stopped | drive home along the route, no shortcut through furniture, and dock | `Back at the lab` | |
| 4 | Press button 2 just after it starts docking | stop, not finish the dock | `Stopped` | |
| 5 | `touch ~/STOP` from a second login while it drives, then `rm ~/STOP` | stop | `Stopped` | |
| 6 | `pkill -KILL -f '[d]elivery_mission.py'` while it drives (the program dies without cleaning up) | stop within a few seconds | `NEED HELP` / `Trip broke off` | |
| 7 | Block the path with a box for 15 seconds, then remove it | hold, then drive on | `Please step aside`, then the trip text | |
| 8 | Run the mission by hand over ssh ([README, "Supervised runs"](../README.md#9-phase-2-supervised-runs)), without `nohup`, then close the terminal while it drives | stop | `Stopped`, then `Trip ended` (since 2027-01-02: `Stopped` stays) once the menu takes the screen back; no menu list over the trip while it drives | |
| 9 | Only if the menu file has an own program that moves: start it, press button 2 | stop, and nothing else starts afterwards | the program's name, `Stopped` | |
| 10 | Same program running: `systemctl --user restart delivery-menu` | keep running | `Own program` / `Running`; button 2 still stops it | |

After 6: check that the robot really is standing still before touching anything, then carry it to the dock.

In 1 and 4 (added 2027-01-02): `Stopping` for a moment is normal. `Stopped` / `EStop is on`, or `NOT STOPPED`, means the base needed more than 3 s to end the cancelled undock or dock: keep the log, and choose `EStop Release` only with the robot standing still. Also try 1 once while the screen still shows `stand clear` turning into the undock: the robot must not undock later on its own.

## Stop that cannot be confirmed (added 2026-12-31)

Tested offline only. Needs the robot, lifted or on blocks, and one person at the controller.

| # | Do this | Expected | OK? |
|---|---|---|---|
| E | Start a trip, then from a second login freeze Nav2 (`pkill -STOP -f '[d]elivery_container'`) and press button 2 | within about 10 s the screen shows `NOT STOPPED` / `EStop is on` / `do not press B`; the wheels are disabled | |
| E2 | In E, watch the screen and the wheels from the moment of the press (added 2027-01-02) | `Stopping` at once; the wheels are disabled within about 5 s, before the `NOT STOPPED` screen | |
| F | Then `bash ~/robot_code/delivery/robot/stop_stack.sh` (or `pkill -CONT -f '[d]elivery_container'` first if it does not end), and only after that clear the emergency stop | the robot stays still | |
| G | On every normal stop in "Stop cases, one trip each" | `Stopped`, never `NOT STOPPED`. A `NOT STOPPED` on a normal stop means the cancel takes longer than allowed: keep the log. The same for `Stopped` / `EStop is on` (added 2027-01-02): one cancel took more than 3 s, so the program set the emergency stop; choose `EStop Release` | |

## Emergency stop during a trip (added 2026-12-31)

Tested offline only. One person at the controller; the floor ahead clear.

| # | Do this | Expected | OK? |
|---|---|---|---|
| H | Before any trip, robot on the dock: `ros2 topic echo --once /wheel_status` | `wheels_enabled: true`. Note the value if it is false on the dock | |
| I | Press **B** halfway to the pickup, wait for the screen, press **B** again | `Stopped` within a second or two; after the second press the robot does **not** move | |
| J | Press **B** during `Starting`, before the undock | `Stopped`; no undock | |
| J2 | Press **B** while the robot is on the dock, then start a trip; press **B** again | `Cannot start` / `EStop is on`; the robot does not move, also not after the second press | |
| J3 | Press button 2 as a drive starts, right after `stand clear` goes away, a few times (added 2027-01-02) | `Stopped`, never `NOT STOPPED` or `EStop is on`; the robot does not go on | |
| K | Three full trips with nobody touching B, including the wait at the pickup and the docking | no `Stopped` by itself. If one appears, the base disables its wheels on its own: keep the log | |

## The menu's repeated cancel (added 2026-12-31)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| L | Row 6 below (kill the mission while it drives), then `grep cancel ~/robot_code/logs/delivery/menu.log` | the robot stops; `navigation cancel confirmed` within a few seconds | |
| M | After row 6, choose `Back to the lab` at once | the trip is offered, or `Please wait` for a few seconds and then offered; never stuck on `Please wait` | |

## Stopping `motion_probe.py` (added 2026-12-31)

Tested offline only. Robot off the dock, two metres of clear floor, one person at the controller. Run from `~/robot_code/delivery/robot` with `source /etc/turtlebot4/setup.bash`.

| # | Do this | Expected | OK? |
|---|---|---|---|
| N | `python3 motion_probe.py wall:left:30`, then Ctrl+C | the robot stops; `wall: cancelled` | |
| O | `python3 motion_probe.py drive:0.5`, then `touch ~/STOP` from a second login; `rm ~/STOP` | the robot stops; `drive: cancelled` | |
| P | `python3 motion_probe.py wall:left:30`, then close the terminal | the robot stops | |
| P2 | The same without a terminal: from the laptop `ssh ubuntu@ADDRESS "source /etc/turtlebot4/setup.bash; python3 ~/robot_code/delivery/robot/motion_probe.py wall:left:30"`, then Ctrl+C on the laptop while it moves | the robot stops within a few seconds (added 2027-01-02; if it goes on, note after how long it stops and stop it with B) | |

## Food on board after a stop (added 2027-01-02)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z7 | Press "food placed" at the food court, press button 2 on the way back, then `Back to the lab` and press button 1 at the lab | `Your food is here` and a sound before docking; `Thank you!` / `Docked` | |
| Z8 | After that, `Back to the lab` on a later stopped trip that had no food | no food prompt | |

## A trip the menu did not start (added 2027-01-02)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z9 | Run a trip by hand over ssh with the menu running; press button 2 on the way back with "food placed" | after the end the menu shows `Stopped`, not `Trip ended` | |

## Position after a pause (added 2027-01-02)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z10 | In every `Back to the lab` trip, note the `position` line of its `menu_*.out` (`std ... m ... rad`), also after a trip that drove well | values to decide a limit later; none is set now | |
| Z11 | During all trips above | never `Position jumped`. If it appears with the robot standing where it should, keep the log | |

## A dropped session without a terminal (added 2027-01-02)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z12 | Start the mission from the laptop with `ssh ubuntu@ADDRESS "..."` (no terminal), then Ctrl+C on the laptop while it drives | the robot stops at the latest at the next logged event; note how long it takes, and use button B if it drives on | |

## A trip right after docking (added 2027-01-02)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z13 | As soon as a trip has docked, choose the same trip again and confirm; note how long `Please wait` lasts | `Closing the last trip` / `Please wait`, then a normal start a little later; never a refusal two minutes after Yes | |

## Silent topics (added 2027-01-02)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z14 | Check all trip logs above for `hold buttons`, `hold battery` and `hold dock` | none; if one appears on a healthy robot, roll back and report the log | |

## Warning before every start (added 2026-12-31)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Q | One full trip, standing next to the robot | a sound and `Moving` / `stand clear` about 5 s before the undock, both drives and the dock | |
| R | Press button 2 during `stand clear` | `Stopped`; the robot does not move | |

## Double press (added 2026-12-31)

Tested offline only. Robot on its dock.

| # | Do this | Expected | OK? |
|---|---|---|---|
| S | Press button 1 twice quickly on `Go to food court`, then press 2 | the question `Go to food court?` stays after the double press; nothing starts; 2 goes back to the menu | |
| S2 | On `Go to food court`, tap button 1 about twice a second for 5 s (added 2027-01-02) | the question stays; nothing starts | |
| T | Select `Go to food court`, then touch nothing for 20 s, then press button 1 once | the menu is back after about 15 s; the press only asks the question again | |

## A second mission is refused (added 2026-12-31)

Tested offline only.

| # | Do this | Expected | OK? |
|---|---|---|---|
| U | During a trip, from a second login: `python3 ~/robot_code/delivery/delivery_mission.py --route ~/robot_code/routes/current/route.yaml --trip home --yes` | `REFUSING: another delivery is running`; the first trip goes on unchanged | |
| V | After that trip ends, start a new one | it starts; no `another delivery is running` | |

## Starting and stopping the navigation stack (added 2026-12-31)

Tested offline only. Robot on its dock, no trip running.

| # | Do this | Expected | OK? |
|---|---|---|---|
| W | With the stack running: `ps -ef \| grep [d]elivery_container` | one `component_container_isolated` line that contains `__node:=delivery_container`. If the name looks different, note it: both stack scripts search for it | |
| X | Stop the stack, then run `start_stack.sh nav --route-dir ...` from two logins within a few seconds | one starts; the other says `Already starting` or `already running` | |
| Y | With the stack running, `kill -9` only the `ros2 launch ... delivery_stack.launch.py` process, then run `stop_stack.sh` | the navigation container is stopped; `ps` shows no `delivery_container` | |

## EStop from the menu (changed 2026-12-31)

Tested offline only. Robot on blocks or with clear floor, one person at the controller.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z1 | Select `EStop`, then select it again | `EStop ON` both times, within a second or two; the wheels stay disabled | |
| Z2 | Select `EStop Release`, answer `1 = Yes` | `Release EStop?` first, then `EStop off`; the wheels are enabled and the robot stays still | |
| Z3 | After Z1, note how long `EStop ON` takes | under 3 s. A `not confirmed` with the wheels really stopped means the wait is too short: keep the log | |

## Cancel of Dock, Undock and Wall Follow from the menu (added 2027-01-02)

Tested offline only. One person at the controller; clear floor.

| # | Do this | Expected | OK? |
|---|---|---|---|
| Z4 | Choose `Wall Follow Left`, press 2 after 2 s | `Cancelling` at most briefly, then `Cancelled`; the robot stops. `Not confirmed` means the base does not report the end in time: keep `menu.log` | |
| Z5 | Choose `Dock` in front of the dock, press 2 while it moves | the same; the robot does not go on docking | |
| Z6 | Choose `Wall Follow Left`, then `systemctl --user restart delivery-menu` while it moves | the robot stops within a few seconds | |

## Afterwards

- Copy `~/robot_code/logs/delivery/menu.log` and the trip's `menu_*.out` for every line that failed, even if the robot looked right.
- Write the date, the release from `deploy.py status` and the result of each line into the TB-29 block of the [roadmap](../../ROADMAP.md).

## Waiting for robot time (added 2027-01-02)

Not built. Each needs the robot first.

| # | Do this | Then | OK? |
|---|---|---|---|
| W1 | With the stack running and the robot standing off the dock, run `python3 sensor_report.py --seconds 60` ([examples](../../examples/README.md)) a few times, also while the camera and other programs run; note the largest `/scan` gap | if it stays well under 2 s, lower `SCAN_STALE` and `source_timeout` together. Until then the robot can drive up to about 0.4 m on old lidar data | |
| W2 | Plan time with a clear floor for a stop gate between the collision monitor and the base: the mission publishes "alive", and the gate passes zero speed when that stops | until it exists, a frozen or killed mission with the menu service not running leaves Nav2 driving: stop with the controller or the power button | |

## Known limits, not tested here

- Losing Wi-Fi changes nothing: the trip runs on the robot. Stop it with button 2 or the controller.
- `EStop` on the menu shows `EStop ON` when the request is sent, not when the base confirms it. Do not rely on the screen: check the wheels. *(2026-12-31: the menu now waits for the base's answer and `/wheel_status`; see "EStop from the menu" above.)*
- If the trip program is killed while the robot is docking, the screen shows `NEED HELP` but the base may finish the dock.
- Stop on a `.sh` own program ends the shell at once, so a `trap ... INT` clean-up in the script may not run.
- The navigation stack started or restarted away from the dock (also during the wait at the pickup) assumes the robot is on the dock. Nothing in the software catches this yet. *(2026-12-25: `start_stack.sh nav` now refuses unless `/dock_status` says docked. Still not caught: a robot moved by hand while the stack keeps running, and the launch file started without the script.)*
- Stopping the menu service in the second after `Dock`, `Undock` or `Wall Follow` was chosen can leave that action running.
