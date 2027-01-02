# Campus test plan for the delivery (ROADMAP TB-29)

Status: prepared offline on 2026-12-16. Nothing in this plan has been run on the real robot or on campus. Every number below that comes from the tools is a **proposal made before the first campus run**; change it after the first runs and record why (section 9).

This plan covers the step from "the food court run works in a small room" to "the supervised campus demo". It is written for any lab member. Commands run from the repository root unless a line says "on the robot". The manual for the delivery itself is the [delivery README](../README.md); the mission's rules are in [delivery_core.py](../delivery_core.py).

## 1. What blocks the campus delivery

| Blocker | Needs the robot or people? | What can be prepared without the robot |
|---|---|---|
| No campus map and no campus route yet | Yes: the map is made by driving along the wall on campus (README section 6) | The route format and its checks ([route_check.py](../tools/route_check.py)), the planner ([plan_route.py](../tools/plan_route.py)), the rehearsal with the route's own timings ([rehearse.py](../tools/rehearse.py)) |
| `~/robot_code/routes/current` still points at the home test route | Yes: one command on the robot | The check that catches it: `route_check.py --routes-dir ~/robot_code/routes --expect-current NAME` (item PRE-06). If `current` is repointed while the navigation stack keeps running, the mission now refuses when the maps or masks differ: stop the stack and start it again (with the robot on the dock: the start refuses elsewhere) |
| Behaviour on a long route is unknown: SLAM scale on a long wall, glass, driving load, Wi-Fi during a run (README section 13) | Yes | The stages and the go / no-go rules (section 4), so the first runs are judged by rules written beforehand |
| The campus network may not let a computer reach the robot (seen on 2026-11-26: the robot's campus address was unreachable from a laptop on the campus Wi-Fi) | Yes | The plan does not rely on the link during a trip (section 5, "Lost Wi-Fi"); item PRE-10 checks it before leaving the lab |
| Bump, cliff and wheel-drop alarms are probably inactive: the robot does not republish `/hazard_detection` (ROADMAP TB-25). The base itself still stops on a bump or a cliff | Yes, to confirm | Nothing in software; the supervising person stays within reach of the stop (PRE-11) |
| Doors and elevators: the robot cannot open a door or use an elevator and has no code for either | No | Choose a route without them (PRE-04); the mission's reaction to a door that stays shut is rehearsed (`door_closed`, `blocked_long`) |
| Recovery after a low-battery alarm in a corridor is manual (the mission stops and does not drive on; a "Back to the lab" trip refuses too, because its start check needs the minimum battery) | Decision | Documented in section 5; a possible later change is listed in section 10 |
| Access to the robot and to campus at the agreed time | People | Nothing |

## 2. What is prepared offline

| Piece | File | What it does | Tested by |
|---|---|---|---|
| Route format | [route.example.yaml](../route.example.yaml), `parse_route` in [delivery_core.py](../delivery_core.py) | The file format and its syntax rules (types, buttons, timeouts, battery as a fraction) | `test_delivery_mission.py` |
| Route sense check | [tools/route_check.py](../tools/route_check.py) | What the numbers mean: hand-off distance and direction against the dock, time of each leg against `leg_timeout_s`, start battery against the alarm level, poses on free map cells, route length, and the `current` link on the robot | `test_delivery_route_check.py` |
| Rehearsal | [tools/rehearse.py](../tools/rehearse.py) | The real mission against a simulated robot on a virtual clock, one scenario per failure (section 6), timed from your route | `test_delivery_rehearse.py` |
| Go / no-go | [tools/campus_gate.py](../tools/campus_gate.py) | Reads the `SUMMARY` line of each run and says GO or NO-GO for the next stage; prints the checklist | `test_delivery_campus_gate.py` |

None of this moves a robot. A pass means the mission's decisions and the route's numbers are consistent; it says nothing about the real floor, lidar or radio.

## 3. Before a trip: the pre-flight checklist

Print it with `python TurtleBot/delivery/tools/campus_gate.py checklist`. "tool" items have a command and a result; "person" items are a look and a decision. Do them in order; one failed item is a no-go until it is fixed and the item is done again.

| Item | Who | Check |
|---|---|---|
| PRE-01 | tool | The offline suite passes on the files that are deployed: `python TurtleBot/delivery/tools/verify_all.py` |
| PRE-02 | tool | The campus route passes the route check with its map, and is longer than the home test route: `python TurtleBot/delivery/tools/route_check.py ROUTE_FOLDER --map MAP.yaml --min-length 20` (exit 0; read the warnings) |
| PRE-03 | tool | The rehearsal passes for that route: `python TurtleBot/delivery/tools/rehearse.py --route ROUTE_FOLDER` (every scenario PASS) |
| PRE-04 | person | The route was walked at the time of day of the trip. No stairs, elevator, door that closes, or glass edge on it. Crowds, cables and ramps are noted |
| PRE-05 | tool | The release on the robot is the one that was tested: `python TurtleBot/delivery/tools/deploy.py status --host ubuntu@ADDRESS` |
| PRE-06 | tool | On the robot, `routes/current` points at the campus route and that route is valid: `python3 ~/robot_code/delivery/tools/route_check.py --routes-dir ~/robot_code/routes --expect-current NAME`. To repoint: `ln -sfn NAME ~/robot_code/routes/current` |
| PRE-07 | person | The robot is on its dock, charged above 40 percent, Ethernet cable out |
| PRE-08 | person | No `~/STOP` file and no other mission or navigation stack running |
| PRE-09 | tool | With the navigation stack running, the dry run passes on the robot: `python3 ~/robot_code/delivery/delivery_mission.py --route ~/robot_code/routes/current/route.yaml --dry-run` (exit 0, nothing moves) |
| PRE-10 | person | The operator can reach the robot from the computer in use, at the address on the robot's screen. Campus Wi-Fi can separate devices: check before leaving. If it fails, run from the front-panel menu only |
| PRE-11 | person | A person walks within reach of the emergency stop (controller B, or button 2 on the front panel). A second person waits at the pickup. The vendor and the student know which button to press, and that nobody else presses one |
| PRE-12 | person | The area is told about the demo, and the time is outside the lunch rush |
| PRE-13 | person | It is decided where the `SUMMARY` line of each run is kept (a text file you paste it into is enough), so the gate can read it |

## 4. Stages and go / no-go

The next stage starts only after GO for the one before. Print the criteria with `campus_gate.py stages`; judge the recorded runs with `campus_gate.py gate STAGE FILE...`, where each file holds the `SUMMARY` lines (the mission prints one at the end of every run; the menu keeps them in its per-trip output files).

| Stage | What is driven | Clean runs needed, in a row | Exit codes accepted |
|---|---|---|---|
| `walk` | The whole route once, a person walking next to the robot, food optional | 1 | 0 or 4 |
| `solo` | The whole route with food, the person following a few metres behind | 2 | 0 |
| `demo` | The whole route with food, the real vendor and student | 3 | 0 |

A run is **clean** when all of these hold:

- the exit code is one the stage accepts (no alarm, no refusal);
- at most 1 hold and at most 1 retry (a leg retry or a dock retry);
- blocked for at most 60 s;
- the battery at the end is at least 20%, and at most 15% of the charge was used;
- optional: it finished within `--max-duration` seconds.

A run stopped on purpose (exit 130) is skipped: it neither counts nor breaks the row, but write down why it was stopped. A "Back to the lab" trip and a run of another route than the newest run are skipped the same way. A file without a `SUMMARY` line (a run that did not finish) is a NO-GO until it has been looked at and left out. The same run in two files counts once. Any other run that is not clean sets the count back to zero. **Any alarm is a no-go until its cause is written down and fixed or accepted by the person in charge**; the gate cannot judge that, so do not clear it by running again.

**Go for the demo** needs, besides GO for `demo`: every pre-flight item done on the day, the time of day as planned, and the person in charge saying yes.

**Stop the whole test at once (no-go for the day)** if: the robot touches a person or an object; an emergency stop does not work when tried; the robot leaves the planned lane by more than about 1 m; two alarms in one day with different causes; or the battery alarm appears.

### Measuring the battery use

No figure for how much charge a trip costs exists yet. After the first full runs on a route, measure it and check the route against it:

```bash
python TurtleBot/delivery/tools/campus_gate.py usage ROUTE_FOLDER mission.log
python TurtleBot/delivery/tools/route_check.py ROUTE_FOLDER --battery-per-100m FIGURE
```

`usage` takes the runs that drove the whole route (delivered, not collected or no food), with both battery readings, and prints the median and the highest charge used per 100 m, as a fraction. `route_check.py` then reports an error when a trip starting at `min_battery_start` would end below the alarm level 0.15, and a warning when it would end below 0.20. The end reading is taken after docking, and readings on a route shorter than 20 m are too coarse to use.

## 5. Failure handling

What the mission does by itself, and what the people at the robot do. "Rehearsed" means a scenario in `rehearse.py` checks the mission's behaviour; the real robot's behaviour is **not verified**. After any alarm the robot stands still, plays the alarm sound and shows `NEED HELP` with the reason; it never drives on by itself.

| Situation | What the mission does | What the people do |
|---|---|---|
| Battery too low before the start | Refuses to start (exit 2); the screen says why. Rehearsed: `low_battery_start` | Charge on the dock, start again |
| Battery falls below 15% during a trip | Alarm and stop where it stands (`Battery low`). Not during the final dock: a low battery never stops the dock, because the dock charges it. Rehearsed: `low_battery_midroute`, `low_battery_while_docking` | Carry the robot to the dock by hand. The "Back to the lab" entry checks the same minimum battery before it starts, so it refuses |
| Wi-Fi lost, or the operator's computer cannot reach the robot | Nothing: the mission, the menu and navigation run on the robot and need no link during a trip. Only the operator's view (ssh, Studio) is lost. **Not simulated and not verified on campus** | Keep walking with the robot. Stop with button 2 on the front panel or the emergency stop. Do not start a trip that depends on the link (PRE-10) |
| Odometry stops for a few seconds (TB-25) | Holds: cancels the goal, stops, waits up to 60 s for steady odometry, resumes with the remaining poses; at most 3 holds per leg. Rehearsed: `odometry_glitch` | Nothing, unless it alarms |
| Odometry or lidar stays away | Alarm `Odometry lost` after 60 s, `Lidar lost` after 30 s. Rehearsed: `odometry_lost`, `lidar_lost` | Restart the stack, and run the trip from the start. The robot must be on the dock first (carry it there): `start_stack.sh nav` refuses elsewhere (2026-12-25) |
| Navigation stops answering | Alarm `Nav2 stopped` after 3 failed liveness polls (about 6 s). Rehearsed: `nav2_down` | Restart the stack, with the robot on the dock (carry it there first; elsewhere the start refuses) |
| Blocked path (people, a cart) | After 8 s: chime and `Please step aside`; the blocked time does not count toward the leg timeout; goes on when free. After 120 s blocked: alarm `Blocked`. Rehearsed: `blocked_brief`, `blocked_long` | Ask people to step aside; clear the path |
| Door that stays shut | Seen as a blocked path, or as a failed goal: one retry with cleared costmaps, then alarm `Navigation failed`. A door that opens before the retry is delivered. Rehearsed: `door_closed`, `door_opens_on_retry`. Glass doors may be invisible to the lidar: **not verified** | Open it, then start again, or use "Back to the lab" if the robot still has its position on the map. Prevent it: no doors on the route (PRE-04) |
| Elevator or stairs | **Not supported.** There is no code for either, and a stair edge is only what the base's cliff sensors see | Not part of the route. A route that needs one is a different project |
| A leg takes far longer than planned | Alarm `Leg timeout` after `leg_timeout_s` (blocked and hold time excluded). Rehearsed: `leg_never_ends` | Find out why before another run (a lane the planner did not see, a lost position) |
| Bump, cliff, wheel drop | Alarm if the hazard report reaches the mission; probably inactive, see section 1. Rehearsed (the decision only): `bump` | The supervising person is the safety |
| Dock fails | One retry from 0.45 m in front of the dock; a second failure is an alarm `Dock failed`. Rehearsed: `dock_retry`, `dock_fails` | Put the robot on the dock by hand |
| Undock fails | Alarm `Undock failed`. Rehearsed: `undock_fails` | Check the dock area, the cable, the battery |
| Stop pressed (button 2, `~/STOP`, Ctrl+C) | Cancels the goal, stops, shows `Stopped` (exit 130). Rehearsed: `stop_midroute` | Write down why it was pressed |
| Nobody places the food, or nobody presses "received" | Drives home empty (exit 4), or docks anyway with the food message on the screen. Rehearsed: `no_food`, `handoff_timeout` | Nothing |

After an alarm: read the reason on the screen, copy the `SUMMARY` line and the last lines of the trip's output file into the record, fix the cause, and only then start again (the gate counts the alarm).

## 6. Rehearsal

```bash
python TurtleBot/delivery/tools/rehearse.py --list
python TurtleBot/delivery/tools/rehearse.py --route ROUTE_FOLDER
python TurtleBot/delivery/tools/rehearse.py --route ROUTE_FOLDER --scenario blocked_long -v
```

The scenarios (all must PASS before the first run):

| Scenario | Situation | The mission must |
|---|---|---|
| `happy` | Food placed and received | Deliver, exit 0 |
| `no_food` | Nobody places food | Drive home empty, exit 4 |
| `handoff_timeout` | Nobody presses "received" | Dock anyway, exit 0 |
| `low_battery_start` | Battery below the route's minimum | Refuse, exit 2, never undock |
| `low_battery_midroute` | Battery below the alarm level on the way | Alarm, exit 3, stop |
| `low_battery_while_docking` | Same, during the final dock | Finish the dock, exit 0 |
| `blocked_brief` | Blocked for 20 s | Ask to step aside, go on, exit 0 |
| `blocked_long` | Blocked for good | Alarm `Blocked` |
| `door_closed` | Two failed navigation goals | One retry, alarm `Navigation failed` |
| `door_opens_on_retry` | One failed goal, then fine | One retry, exit 0 |
| `leg_never_ends` | A leg never ends | Alarm `Leg timeout` |
| `odometry_glitch` | Odometry away for 8 s | One hold, resume, exit 0 |
| `odometry_lost` | Odometry away for 90 s | Alarm `Odometry lost` |
| `lidar_lost` | Lidar away for 45 s | Alarm `Lidar lost` |
| `nav2_down` | Navigation stops answering | Alarm `Nav2 stopped` |
| `bump` | A hazard report | Alarm |
| `stop_midroute` | Stop pressed | Stop, exit 130 |
| `dock_retry` | First dock fails | Retry, exit 0 |
| `dock_fails` | Both docks fail | Alarm `Dock failed` |
| `undock_fails` | Undock fails | Alarm `Undock failed` |

Every scenario also checks that the last thing the mission does is tell the base to stop. Timings follow the route you give: legs take length divided by 80 percent of `settings.max_speed`. A route whose first leg is shorter than 30 s (the home test room) prints a note: several scenarios need a leg that is still running when the event happens.

## 7. Route check

```bash
python TurtleBot/delivery/tools/route_check.py ROUTE_FOLDER --map MAP.yaml --min-length 20
```

Errors (exit 1) stop the route; warnings are read and decided. The rules and their numbers are at the top of [route_check.py](../tools/route_check.py): hand-off at most 1.3 m from the dock (the dock was found from about 1.55 m facing it on the real robot, and the goal tolerance lets the robot stop 0.25 m short), within 30 degrees of facing it (error at 60); a leg's estimated time against `leg_timeout_s` (error above it, warning above 70 percent); `min_battery_start` above the alarm level 0.15 (warning below 0.30); poses outside the map or on an occupied cell (error) or an unknown cell (warning).

The same check is on the Routes screen of TurtleBot Studio (**Check**, on the robot's copy of the route and its map), once a delivery package from 2026-12-16 or later is deployed. **Not verified on the real robot.**

## 8. Order of work when the robot can be reached again

1. Read the robot's state with the read-only health check; confirm which release is deployed (PRE-05) and that the stack and menu service are fine.
2. Deploy the current repository with `deploy.py`, run the dry run (PRE-09), and repoint `routes/current` only after the campus route exists (PRE-06).
3. Map the route on campus, clean the map, plan the route (README sections 6 to 8), then run PRE-02 and PRE-03 with the real map.
4. Walk the route (PRE-04). Run stage `walk`, then judge it with the gate.
5. Run the failure tests that are safe for real (Stop mid-route, "Back to the lab" from where the robot stands, a dock that fails; README section 9), because the rehearsal cannot show what the real robot does there. Then stages `solo` and `demo`.
6. Write the results into the TB-29 Progress block, the README section 13 and MAINTENANCE.md; update the numbers in section 4 if the first runs show they are wrong.

## 9. Changes to this plan

- 2026-12-16: first version, prepared offline (route check, rehearsal, gate and checklist; 20 rehearsal scenarios). Limits in section 4 are proposals, not measurements.
- 2026-12-23: the gate skips "Back to the lab" trips and other routes' runs, reports files without a `SUMMARY`, and counts a run once; the mission refuses a route whose map differs from the running stack's; offline only.
- 2026-12-16, later: battery-use measurement and budget check added (section 4); the route check added to Studio's Routes screen (section 7).

## 10. Open design points (not done)

- A low-battery alarm in a corridor ends with the robot standing still. A "return to the dock while the battery still allows it" step would need a battery-per-metre figure from real runs; none exists yet. The tool to measure it does (section 4); the mission itself is unchanged.
- The hazard topic is not republished (section 1); fixing that is a robot-side change that needs a MAINTENANCE.md row.
- Studio shows the route check (section 7) but not the rehearsal. The route check is in Studio 2.2.2 (2026-12-19). To change the Studio side, edit the modules under `tools/studio/desktop` and `tools/studio/bridge` and regenerate `studio.py` and `robot_bridge.py` with `bundle.py`.
