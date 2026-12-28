# Delivery tools (laptop)

Tools for the delivery project that run on your own computer (Windows, macOS or Linux) and do not move the robot, except `deploy.py`, which copies files to it.

| File | What it does | Runs on (laptop / robot / CI) |
|---|---|---|
| `deploy.py` | Packs `TurtleBot/delivery` and deploys it to the robot as a numbered release, with `status` and `rollback` | laptop (uses `ssh` and `scp`) |
| `plan_route.py` | Plans a wall-hugging route on a saved map and writes the route, masks and a preview (`--json` also prints the paths) | laptop |
| `route_spec.example.yaml` | Example input for `plan_route.py` (made-up numbers for the test hall) | laptop |
| `make_localization_params.py` | Writes the AMCL settings for one route, with the dock pose as initial pose | robot (called by `start_stack.sh`) |
| `route_check.py` | Checks what a route's numbers mean (hand-off against the dock, leg times, battery, poses on the map, the images the map and mask yaml files name, the `routes/current` link, and with `--battery-per-100m` the battery budget); exit 1 on an error. Also behind Studio's **Check** button on the Routes screen | laptop, or the robot (standard library plus PyYAML) |
| `rehearse.py` | Runs the real mission against a simulated robot for 20 situations (low battery, blocked path, closed door, lost sensors, failing dock, Stop ...), timed from your route (`--json` prints the results as data) | laptop |
| `campus_gate.py` | GO or NO-GO for the next campus stage from recorded `SUMMARY` lines; prints the pre-flight checklist; `usage` measures battery use per 100 m from real runs | laptop |
| `verify_all.py` | One command that runs lint, syntax checks, the link check and the offline tests | laptop, CI |

Main command, from the repo root:

```bash
python TurtleBot/delivery/tools/verify_all.py
```

Campus preparation (added 2026-12-16, none of it moves the robot; see [../docs/CAMPUS-TEST-PLAN.md](../docs/CAMPUS-TEST-PLAN.md)): `python TurtleBot/delivery/tools/route_check.py ROUTE_FOLDER --map MAP.yaml`, `python TurtleBot/delivery/tools/rehearse.py --route ROUTE_FOLDER`, `python TurtleBot/delivery/tools/campus_gate.py checklist`.

Other commands: `python TurtleBot/delivery/tools/deploy.py deploy --dry-run` (shows every step, changes nothing) and `python TurtleBot/delivery/tools/plan_route.py --map my_map.yaml --info`. Options for each are in the header of the file.

See also: [delivery/README.md, Copy the folder to the robot](../README.md#4-connecting-and-copying-the-folder-to-the-robot) and [Offline tests](../README.md#12-offline-tests).
