# Dashboard

`factory dashboard` serves a live statechart of the project's stations. The user presses Run now and watches the ship move through stations as checks pass or fail, then reads each check's command and output, and browses earlier runs. Only the page itself can start runs.

## Sub-features

- `dash-load` the page shows the project name, root, `Idle` or the latest result, and SSE `live`.
- `dash-run` Run now starts a run (trigger `dashboard`). The mission log streams, the pill ends at `Landed` or `Failed at <label>`.
- `dash-live` runs started elsewhere (CLI, hook) stream into an open page without a reload.
- `dash-detail` clicking a station shows each check's command, state, time and output.
- `dash-history` clicking a past run in Runs loads it into the chart.
- `dash-progress` while a run is going, `#detail` shows `#progress` (`N of M checks done`) and `Running now: <Station> › <check>` for every running check, parallel ones included. The pill stays `Running` until the finished run has loaded, then goes straight to `Landed` or `Failed at …` (never `Idle` in between).
- `dash-setup` the `#setup` card reads `/api/state`'s `hookInstalled`. `#hookTag` says `hook installed` or `hook not installed`; when not installed it tells the user to run `factory hook install`, then restart Claude Code.
- `dash-narrow` below 1000px the columns flatten: chart, legend, `#detail`, Mission log, Feature map, Lessons, Runs, `#setup`. Below 640px the chart stacks vertically with 124px rows and `#fig` grows to fit, so no label touches the next station.
- `dash-lessons` rule counts against baselines, and the comment budget.
- `dash-safety` POST `/api/run` without `x-factory: 1` or from another origin gets 403, and any Host other than localhost/127.0.0.1 gets 403.

## How to get to it (user POV)

- `factory dashboard` (`--port N`, `--no-open`). It opens the browser on macOS unless `--no-open` is passed.
- `npm run dashboard` in this repo.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance (no runs), doctor all `ok`. `B=~/.claude/skills/gstack/browse/dist/browse`, `EV=$($V evidence)`.

- **Load.** Run `$B goto "$($V url)"` and `$B snapshot -i`. The one interactive ref is `[button] "Run now"`. `$B js 'document.getElementById("pillT").textContent'` returns `Idle`. Save `$B screenshot $EV/dash-01-before.png`.
- **Run now.** Run `$B click @e1`, then poll `$B js 'document.getElementById("pillT").textContent'` every 0.5 s until it matches `Landed|Failed`. It becomes `Landed` in about 3 to 5 s.
- **Log and stations.** `$B js '[...document.querySelectorAll("#log div")].map(d=>d.textContent).join("\n")'` shows `Run started by dashboard.` and every check, ending `Landed in …`. The station `aria-label`s read `Architecture rules: passed` … `Landed: all stations passed`. Save `$B screenshot $EV/dash-02-after.png`, then Read it.
- **Side effect.** The copy's `.factory/runs/` has one new run with `trigger` `dashboard` and every station `ok`. The real repo's `.factory/runs` is unchanged.
- **Detail.** Click a station: `$B js 'document.querySelector(".st[data-k=static]").dispatchEvent(new MouseEvent("click",{bubbles:true}))'`. Then `$B js 'document.getElementById("detail").innerText'` shows `Static orbit` with `syntax` and `tests`, each `passed` with `$ node …` and output.
- **Live from CLI.** With the page open, run `$V cli -- run`. Without a reload, the log gains `Run started by cli.` and `#hist button` count goes up by one.
- **Failure view.** Append `// probe` to the copy's `src/store.mjs` and press Run now. The pill reads `Failed at Debris sweep`, the `sweep` station is `failed`, and `#detail` shows the comment budget output. Relaunch afterwards.
- **Progress.** Before pressing Run now, record pill changes: `$B js 'window.trace=[];new MutationObserver(()=>trace.push(pillT.textContent)).observe(pillT,{childList:true,subtree:true,characterData:true})'`. After the click, wait in-page for `/[1-9] of/` in `#detail` innerText (a `requestAnimationFrame` loop inside a `$B js` Promise), then screenshot. At the end `[...new Set(trace)]` is `Running -> Landed` or `Running -> Failed at …`.
- **Setup status.** On a fresh instance `#hookTag` is `hook not installed`. Run `$V cli -- hook install`, reload: `hook installed`, and `curl $($V url)/api/state` has `"hookInstalled":true`.
- **Narrow.** `$B viewport 390x844`, reload, and sort `#fig,.legend,main .card` by `getBoundingClientRect().top`: `#detail` comes third. Read the screenshot for label overlaps.
- **Safety.** Run `curl -s -o /dev/null -w '%{http_code}' -X POST $($V url)/api/run` (403), the same with `-H 'origin: https://evil.example' -H 'x-factory: 1'` (403), and `curl -s -o /dev/null -w '%{http_code}' -H 'host: attacker.example' $($V url)/api/state` (403).

## Gotchas

- SVG stations are `role="button"` groups, but `snapshot -i` does not list them. Click them through `$B js` as above.
- Fonts load from Google Fonts. Offline, the page still works but screenshots use fallback fonts. That is not a bug in the change.
- The server binds 127.0.0.1 only. `--port 0` (used by vf.sh) picks a free port. With a fixed port it tries the next 10 if busy, so always read the URL from `$V url`.
- A second Run now press during a run gets 409. The button is disabled while `Running`.
- `#live` stays `connecting` until the first SSE open. Wait for `live` before asserting on live events.
