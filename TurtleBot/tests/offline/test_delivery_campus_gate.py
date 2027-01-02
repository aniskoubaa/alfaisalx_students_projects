"""Offline tests of tools/campus_gate.py: reading the SUMMARY line of a mission run, the go / no-go for each stage of the
campus test, and the pre-flight checklist (which docs/CAMPUS-TEST-PLAN.md must repeat item for item).
No robot and no ROS. Usage (from the repo root or from this folder): python test_delivery_campus_gate.py
"""
import contextlib
import io
import os
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
DELIVERY = os.path.normpath(os.path.join(HERE, '..', '..', 'delivery'))
sys.path.insert(0, DELIVERY)
sys.path.insert(0, os.path.join(DELIVERY, 'tools'))
import campus_gate as cg  # noqa: E402
import delivery_core as core  # noqa: E402

fails = 0
count = 0


def check(name, cond, info=''):
    global fails, count
    count += 1
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info else ''))
    if not cond:
        fails += 1


def line(code=0, outcome='delivered', duration=700, holds=0, retries=0, blocked=0, start=0.85, end=0.78, run='r1'):
    """A SUMMARY line made by the mission's own formatter."""
    result = core.MissionResult(code, outcome, '', [], run, duration, holds, retries, blocked, start, end)
    return core.format_summary(result)


def runs_of(*lines):
    return [cg.parse_summary(x, 'f.log') for x in lines]


# ---------------------------------------------------------------- reading the SUMMARY line
r = cg.parse_summary('2026-12-01 10:00:00 ' + line(run='20261201T100000Z-ab12cd', holds=2, blocked=7))
check('a SUMMARY line made by format_summary is read back field by field',
      (r.run, r.exit, r.outcome, r.duration_s, r.holds, r.retries, r.blocked_s) ==
      ('20261201T100000Z-ab12cd', 0, 'delivered', 700.0, 2, 0, 7.0) and abs(r.battery_start - 0.85) < 1e-9
      and abs(r.battery_end - 0.78) < 1e-9, str(r))
check('"na" batteries (no reading) read as None', cg.parse_summary(line(start=None, end=None)).battery_end is None)
check('a line without SUMMARY gives None', cg.parse_summary('result: delivered (exit 0)') is None)
check('a SUMMARY line without an exit code gives None', cg.parse_summary('SUMMARY run=x outcome=alarm') is None)
check('a damaged number gives None for that field, not a crash',
      cg.parse_summary('SUMMARY run=x exit=0 outcome=delivered duration_s=abc holds=1').duration_s is None)
with tempfile.TemporaryDirectory() as tmp:
    a, b = os.path.join(tmp, 'a.log'), os.path.join(tmp, 'b.out')
    with open(a, 'w', encoding='utf-8') as f:
        f.write('noise\n' + line(run='one') + '\nmore noise\n')
    with open(b, 'w', encoding='utf-8') as f:
        f.write(line(code=3, outcome='alarm', run='two') + '\n')
    got = cg.read_runs([a, b])
    check('read_runs keeps the order of files and lines and the file name', [x.run for x in got] == ['one', 'two']
          and got[0].source == 'a.log' and got[1].source == 'b.out', str(got))

    # ---------------------------------------------------------------- the command line
    def run_main(args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            code = cg.main(args)
        return code, buf.getvalue()

    good = os.path.join(tmp, 'good.log')
    with open(good, 'w', encoding='utf-8') as f:
        f.write(line(run='x') + '\n')
    code, out = run_main(['gate', 'walk', good])
    check('main gate: one clean delivered run is GO for the walk stage', code == 0 and 'GO' in out and 'NO-GO' not in out, out)
    code, out = run_main(['gate', 'solo', good])
    check('main gate: one clean run is NO-GO for solo (needs two)', code == 1 and 'NO-GO' in out
          and '1 clean run(s) in a row, 2 needed' in out, out)
    code, out = run_main(['gate', 'walk', a, b])
    check('main gate: an alarm as the last run is NO-GO and the reason names the run', code == 1 and 'two' in out, out)
    empty = os.path.join(tmp, 'empty.log')
    open(empty, 'w').close()
    check('main gate: a file without SUMMARY lines exits 2', run_main(['gate', 'walk', empty])[0] == 2)
    check('main gate: a missing file exits 2', run_main(['gate', 'walk', os.path.join(tmp, 'none.log')])[0] == 2)
    check('main checklist and stages exit 0', run_main(['checklist'])[0] == 0 and run_main(['stages'])[0] == 0)

# ---------------------------------------------------------------- the clean-run rules, one at a time
walk, solo, demo = cg.STAGES['walk'], cg.STAGES['solo'], cg.STAGES['demo']
check('a normal delivered run is clean for every stage', all(not cg.run_problems(runs_of(line())[0], s)
                                                              for s in (walk, solo, demo)))
check('no_food (exit 4) is clean for walk but not for solo', not cg.run_problems(runs_of(line(4, 'no_food'))[0], walk)
      and cg.run_problems(runs_of(line(4, 'no_food'))[0], solo))
check('an alarm is never clean', cg.run_problems(runs_of(line(3, 'alarm'))[0], walk))
check('a refusal is never clean', cg.run_problems(runs_of(line(2, 'refused'))[0], walk))
check('holds: one is clean, two are not', not cg.run_problems(runs_of(line(holds=cg.MAX_HOLDS))[0], solo)
      and cg.run_problems(runs_of(line(holds=cg.MAX_HOLDS + 1))[0], solo))
check('retries: one is clean, two are not', not cg.run_problems(runs_of(line(retries=cg.MAX_RETRIES))[0], solo)
      and cg.run_problems(runs_of(line(retries=cg.MAX_RETRIES + 1))[0], solo))
check('blocked time: at the limit is clean, over it is not',
      not cg.run_problems(runs_of(line(blocked=cg.MAX_BLOCKED_S))[0], solo)
      and cg.run_problems(runs_of(line(blocked=cg.MAX_BLOCKED_S + 1))[0], solo))
check('battery at the end: below the minimum is not clean', cg.run_problems(runs_of(line(start=0.30, end=0.19))[0], solo))
check('battery at the end: at the minimum is clean', not cg.run_problems(runs_of(line(start=0.35, end=0.20))[0], solo))
check('battery used: more than the limit is not clean',
      cg.run_problems(runs_of(line(start=0.95, end=0.95 - cg.MAX_BATTERY_USED - 0.02))[0], solo))
check('battery used: exactly the limit is clean',
      not cg.run_problems(runs_of(line(start=0.95, end=0.95 - cg.MAX_BATTERY_USED + 1e-9))[0], solo))
check('no battery reading at the end is not clean', cg.run_problems(runs_of(line(end=None))[0], solo))
check('a known end battery with an unknown start still checks the end only',
      not cg.run_problems(runs_of(line(start=None, end=0.5))[0], solo))
check('a run longer than --max-duration is not clean', cg.run_problems(runs_of(line(duration=901))[0], solo, 900)
      and not cg.run_problems(runs_of(line(duration=900))[0], solo, 900))

# ---------------------------------------------------------------- streaks and verdicts
ok = line()
v = cg.evaluate([], 'walk')
check('no runs is NO-GO with a reason', not v.go and 'no run recorded' in v.reasons[0])
check('walk: one clean run is GO', cg.evaluate(runs_of(ok), 'walk').go)
check('solo: two clean runs in a row are GO, one is not', cg.evaluate(runs_of(ok, ok), 'solo').go
      and not cg.evaluate(runs_of(ok), 'solo').go)
check('demo: three clean runs are GO, two are not', cg.evaluate(runs_of(ok, ok, ok), 'demo').go
      and not cg.evaluate(runs_of(ok, ok), 'demo').go)
v = cg.evaluate(runs_of(ok, ok, line(3, 'alarm', run='bad'), ok), 'solo')
check('an alarm sets the count back to zero: clean, clean, ALARM, clean is NOT GO for solo', not v.go and v.streak == 1
      and 'bad' in v.reasons[0], str(v))
check('three clean runs after an old alarm are GO', cg.evaluate(runs_of(line(3, 'alarm'), ok, ok, ok), 'demo').go)
check('a run stopped on purpose (130) neither counts nor breaks the row',
      cg.evaluate(runs_of(ok, line(130, 'stopped'), ok), 'solo').go)
check('only stopped runs are NO-GO (nothing counted)', not cg.evaluate(runs_of(line(130, 'stopped')), 'walk').go)
check('a slow but otherwise clean run breaks the row under --max-duration', not cg.evaluate(
    runs_of(ok, line(duration=2000)), 'solo', 900).go)
check('walk accepts delivered and no_food, solo accepts only delivered', cg.evaluate(runs_of(line(4, 'no_food')), 'walk').go
      and not cg.evaluate(runs_of(line(4, 'no_food'), line(4, 'no_food')), 'solo').go)
check('stages need more clean runs the closer they are to the demo',
      walk.need < solo.need < demo.need)

# ---------------------------------------------------------------- "Back to the lab" trips are no runs of the stage
alone = cg.evaluate(runs_of(line(0, 'returned_delivered')), next(iter(cg.STAGES)))
check('a "Back to the lab" trip that handed over an order does not count toward a stage', alone.streak == 0,
      str(alone.streak))

# ---------------------------------------------------------------- measured battery use
full = runs_of(line(start=0.90, end=0.84), line(4, 'no_food', start=0.80, end=0.72))
values = cg.battery_per_100m(full, 200.0)
check('battery per 100 m = charge used / route length x 100', [round(v, 4) for v in values] == [0.03, 0.04], str(values))
skipped = runs_of(line(3, 'alarm'), line(4, 'returned'), line(130, 'stopped'), line(start=None, end=0.5),
                  line(end=None), line(start=0.5, end=0.6), line(0, 'returned_delivered'))
check('partial trips, missing readings and a charge that went up are not measured',
      cg.battery_per_100m(skipped, 100.0) == [], str(cg.battery_per_100m(skipped, 100.0)))
with tempfile.TemporaryDirectory() as tmp:
    log = os.path.join(tmp, 'm.log')
    with open(log, 'w', encoding='utf-8') as f:
        f.write(line(start=0.90, end=0.84) + '\n')
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = cg.main(['usage', os.path.join(DELIVERY, 'route.example.yaml'), log])
    # the example route is 99.4 m long: 0.06 used is 0.0604 per 100 m
    check('main usage prints the figure and the route_check command',
          code == 0 and '--battery-per-100m 0.060' in buf.getvalue(), buf.getvalue())
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        bad_route = cg.main(['usage', os.path.join(tmp, 'none'), log])
        with open(log, 'w', encoding='utf-8') as f:
            f.write(line(3, 'alarm') + '\n')
        nothing = cg.main(['usage', os.path.join(DELIVERY, 'route.example.yaml'), log])
    check('main usage exits 2 for an unreadable route and for no full run', bad_route == 2 and nothing == 2,
          f'{bad_route} {nothing}')

# ---------------------------------------------------------------- checklist and its document
ids = [it.id for it in cg.CHECKLIST]
check('checklist ids are unique and numbered PRE-01 upward', len(set(ids)) == len(ids)
      and ids == [f'PRE-{i:02d}' for i in range(1, len(ids) + 1)], str(ids))
check('every item says who answers it; tool items carry a command, person items do not',
      all((it.who == 'tool') == bool(it.command) and it.who in ('tool', 'person') for it in cg.CHECKLIST))
check('checklist_text lists every id and command', all(it.id in cg.checklist_text() and it.command in cg.checklist_text()
                                                       for it in cg.CHECKLIST))
plan = os.path.join(DELIVERY, 'docs', 'CAMPUS-TEST-PLAN.md')
with open(plan, encoding='utf-8') as f:
    plan_text = f.read()
check('the campus test plan repeats every checklist item id', all(it.id in plan_text for it in cg.CHECKLIST),
      str([it.id for it in cg.CHECKLIST if it.id not in plan_text]))
check('the campus test plan names every stage and every rehearsal scenario',
      all(f'`{s}`' in plan_text for s in cg.STAGES) and all(
          f'`{n}`' in plan_text for n in __import__('rehearse').BY_NAME),
      str([n for n in __import__('rehearse').BY_NAME if f'`{n}`' not in plan_text]))
check('the campus test plan states the numbers the gate uses',
      f'{cg.MAX_HOLDS} hold' in plan_text and f'{cg.MAX_BLOCKED_S:.0f} s' in plan_text
      and f'{cg.MIN_BATTERY_END:.0%}' in plan_text and f'{cg.MAX_BATTERY_USED:.0%}' in plan_text)

# ---------------------------------------------------------------- runs that must not count, and files that must not be ignored
def stamped(i, **kw):
    return line(run=f'2026120{i}T100000Z-aaaaa{i}', **kw)


with tempfile.TemporaryDirectory() as tmp:
    def put(name, *lines):
        path = os.path.join(tmp, name)
        with open(path, 'w', encoding='utf-8') as f:
            f.write('\n'.join(lines) + '\n')
        return path

    one = put('one.out', stamped(1, code=0))
    back = put('back.out', stamped(2, code=4, outcome='returned'))
    v = cg.evaluate(cg.read_runs([back]), 'walk')
    check('a "Back to the lab" trip does not count, although the walk stage accepts its exit code', not v.go and v.streak == 0, str(v))
    runs = cg.read_runs([one, one, put('copy.log', stamped(1, code=0))])
    check('the same run in two files counts once', len(runs) == 1, str(runs))
    later = put('later.out', stamped(3, code=3, outcome='alarm'))
    runs = cg.read_runs([later, one])
    check('files given out of time order are judged in time order', [r.exit for r in runs] == [0, 3], str(runs))
    campus = put('campus.out', stamped(6, code=0) + ' route=campus')
    home = put('home.out', stamped(5, code=0) + ' route=home')
    home2 = put('home2.out', stamped(4, code=0) + ' route=home')
    v = cg.evaluate(cg.read_runs([home2, campus, home]), 'solo')
    check('runs of another route than the newest do not add to the row', v.streak == 1 and not v.go, str(v))
    crash = put('crash.out', 'starting. To stop: controller button B')
    unfinished = []
    cg.read_runs([one, crash], unfinished)
    check('a file without a SUMMARY line is reported', unfinished == ['crash.out'], str(unfinished))
    two = put('two.out', stamped(7, code=0))
    code = cg.main(['gate', 'solo', one, two])
    check('two clean runs: GO', code == 0, str(code))
    code = cg.main(['gate', 'solo', one, crash, two])
    check('the same two runs with a trip file that has no SUMMARY: NO-GO', code == 1, str(code))

check('format_summary adds the route folder, and only when known',
      cg.parse_summary(core.format_summary(core.MissionResult(0, 'delivered', '', run_id='r1', route='my route'))).route == 'my_route'
      and 'route=' not in core.format_summary(core.MissionResult(0, 'delivered', '', run_id='r1')))

# the stack was started for one route and `current` now leads to another: refuse, unless the maps are the same
with tempfile.TemporaryDirectory() as tmp:
    def folder(name, pgm):
        d = os.path.join(tmp, name)
        os.makedirs(d)
        for n, data in (('route.yaml', b'x'), ('map.yaml', b'image: map.pgm\n'), ('map.pgm', pgm)):
            with open(os.path.join(d, n), 'wb') as f:
                f.write(data)
        return d

    home_dir, campus_dir, same_map = folder('home', b'P5 home'), folder('campus', b'P5 campus'), folder('home_short', b'P5 home')
    record = os.path.join(tmp, 'stack_route')
    route_of = lambda d: os.path.join(d, 'route.yaml')   # noqa: E731
    check('no record of the stack: nothing to say', core.stack_route_problem(route_of(campus_dir), record) is None)
    with open(record, 'w', encoding='utf-8') as f:
        f.write(home_dir + '\n')
    problem = core.stack_route_problem(route_of(campus_dir), record)
    check('a stack started with another map is refused and says what to do', problem and 'map.pgm' in problem and 'stop_stack' in problem,
          str(problem))
    check('the folder the stack was started with, and another route on the same map, are fine',
          core.stack_route_problem(route_of(home_dir), record) is None and core.stack_route_problem(route_of(same_map), record) is None)

print(f'\n{count - fails} of {count} checks passed')
sys.exit(1 if fails else 0)
