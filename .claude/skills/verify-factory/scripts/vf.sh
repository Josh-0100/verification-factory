#!/usr/bin/env bash
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
TMP_BASE="${TMPDIR:-/tmp}"
VF_HOME="${VF_HOME:-${TMP_BASE%/}/vf-verify}"
VF_HOME="${VF_HOME%/}"
EVIDENCE_ROOT="$REPO/.verify/evidence"

usage() {
  cat <<EOF
Usage: vf.sh <command> [instance]   (instance defaults to "main")

  launch [name]          Copy the working tree to a scratch instance, start its dashboard, wait until ready
  doctor [name]          Read-only health check of an instance
  cli [name] -- <args>   Run "factory <args>" inside the instance copy (Node >= 22.18 on PATH)
  url [name]             Print the instance's dashboard URL
  path [name]            Print the instance's copy of the repo
  evidence [name]        Print the instance's evidence folder
  cleanup [name]         Stop the instance's server, save its logs and runs to evidence, delete the instance
  list                   List instances under $VF_HOME
EOF
}

pick_node() {
  if [ -n "${VF_NODE_BIN:-}" ]; then echo "$VF_NODE_BIN"; return; fi
  local best=""
  for d in "$HOME"/.nvm/versions/node/v*/bin; do
    [ -x "$d/node" ] || continue
    if "$d/node" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exitCode=(a>22||(a===22&&b>=18))?0:1' 2>/dev/null; then best="$d"; fi
  done
  if [ -z "$best" ] && command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exitCode=(a>22||(a===22&&b>=18))?0:1'; then
    best="$(dirname "$(command -v node)")"
  fi
  [ -n "$best" ] || { echo "No Node >= 22.18 found (nvm or PATH). Set VF_NODE_BIN to its bin folder." >&2; exit 2; }
  echo "$best"
}

NODE_BIN="$(pick_node)"
export PATH="$NODE_BIN:$PATH"

inst() { echo "$VF_HOME/${1:-main}"; }
pid_of() { cat "$(inst "$1")/server.pid" 2>/dev/null || true; }
alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }
url_of() { sed -n 's/^Verification factory dashboard: //p' "$(inst "$1")/server.log" 2>/dev/null | head -1; }
ours() {
  local pid="$1" dir="$2"
  ps -o command= -p "$pid" 2>/dev/null | grep -qF -- "--root $dir/repo"
}

own_repository() {
  git -C "$1" init -q
  git -C "$1" add -A
  git -C "$1" -c user.name=vf -c user.email=vf@example.com -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm "launched copy"
}

cmd_launch() {
  local name="${1:-main}" dir; dir="$(inst "$name")"
  if [ -d "$dir" ]; then
    local pid; pid="$(pid_of "$name")"
    if alive "$pid"; then echo "Instance $name is already running at $(url_of "$name"). Use it, or run cleanup $name first." >&2; exit 1; fi
    echo "Instance $name exists but its server is down. Run cleanup $name first." >&2; exit 1
  fi
  mkdir -p "$dir"
  rsync -a --exclude .factory --exclude _to_delete --exclude logs --exclude node_modules --exclude '.claude/worktrees' --exclude '.claude/settings*' --exclude .verify --exclude .git "$REPO/" "$dir/repo/"
  own_repository "$dir/repo"
  local ev="$EVIDENCE_ROOT/$name-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$ev"
  echo "$ev" > "$dir/evidence"
  (cd "$dir/repo" && exec nohup node bin/factory.mjs dashboard --root "$dir/repo" --port 0 --no-open >"$dir/server.log" 2>&1) &
  echo $! >"$dir/server.pid"
  local pid; pid="$(pid_of "$name")"
  for _ in $(seq 1 100); do
    [ -n "$(url_of "$name")" ] && break
    alive "$pid" || { echo "Server exited during launch:" >&2; cat "$dir/server.log" >&2; exit 1; }
    sleep 0.1
  done
  local url; url="$(url_of "$name")"
  [ -n "$url" ] || { echo "No ready line after 10s:" >&2; cat "$dir/server.log" >&2; exit 1; }
  local code; code="$(curl -s -o /dev/null -w '%{http_code}' "$url/api/state")"
  [ "$code" = 200 ] || { echo "Ready line printed but /api/state returned $code" >&2; exit 1; }
  echo "READY $url"
  echo "instance  $dir"
  echo "copy      $dir/repo"
  echo "evidence  $ev"
  echo "node      $(node --version)"
}

cmd_doctor() {
  local name="${1:-main}" dir; dir="$(inst "$name")" ; local bad=0
  say() { printf '%-5s %s\n' "$1" "$2"; [ "$1" = FAIL ] && bad=1 || true; }
  [ -d "$dir/repo" ] && say ok "instance copy $dir/repo" || { say FAIL "no instance $name under $VF_HOME"; exit 1; }
  say ok "node $(node --version) from $NODE_BIN"
  if [ "$(git -C "$dir/repo" rev-parse --path-format=absolute --git-common-dir)" = "$(cd "$dir/repo" && pwd -P)/.git" ]; then say ok "the copy has its own git repository"; else say FAIL "the copy shares git data with another repository"; fi
  local pid; pid="$(pid_of "$name")"
  if alive "$pid"; then say ok "server pid $pid alive"; else say FAIL "server pid ${pid:-none} not running"; fi
  if alive "$pid" && ours "$pid" "$dir"; then say ok "pid $pid is this instance's dashboard"; else say FAIL "pid ${pid:-none} is not this instance's dashboard"; fi
  local url; url="$(url_of "$name")"
  [ -n "$url" ] && say ok "url $url" || say FAIL "no ready line in server.log"
  if [ -n "$url" ]; then
    local port="${url##*:}" owner
    owner="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
    [ "$owner" = "$pid" ] && say ok "port $port owned by pid $pid" || say FAIL "port $port owned by '${owner:-nobody}', not $pid"
    local state; state="$(curl -s "$url/api/state" || true)"
    echo "$state" | node -e '
      let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{
        try{const j=JSON.parse(t);const want=process.argv[1];
          const out=[];
          out.push([j.root===want?"ok":"FAIL",`api root ${j.root}`]);
          out.push([j.config&&!j.configError?"ok":"FAIL",j.configError?`config error: ${j.configError}`:`config "${j.config.name}", ${j.config.stages.flat().length} stations`]);
          out.push(["ok",`${j.runs.length} runs recorded, running=${j.running}`]);
          for(const [s,m] of out)console.log(s.padEnd(5)+" "+m);
          process.exitCode=out.some(o=>o[0]==="FAIL")?1:0;
        }catch(e){console.log("FAIL  /api/state is not JSON: "+t.slice(0,200));process.exitCode=1}})' "$dir/repo" || bad=1
  fi
  local stale=""
  for p in bin src ui factory.config.json package.json; do
    diff -rq "$REPO/$p" "$dir/repo/$p" >/dev/null 2>&1 || stale="$stale $p"
  done
  [ -z "$stale" ] && say ok "copy matches working tree (bin src ui config)" || say WARN "copy is stale vs working tree:$stale. cleanup + launch to test the latest code"
  say ok "evidence $(cat "$dir/evidence" 2>/dev/null)"
  return $bad
}

cmd_cli() {
  local name="main"
  if [ $# -gt 0 ] && [ "$1" != "--" ]; then name="$1"; shift; fi
  [ "${1:-}" = "--" ] && shift
  local dir; dir="$(inst "$name")"
  [ -d "$dir/repo" ] || { echo "No instance $name. Run launch first." >&2; exit 1; }
  cd "$dir/repo" && node bin/factory.mjs "$@"
}

cmd_cleanup() {
  local name="${1:-main}" dir; dir="$(inst "$name")"
  [ -d "$dir" ] || { echo "No instance $name under $VF_HOME. Nothing to clean."; return 0; }
  local pid; pid="$(pid_of "$name")"
  if alive "$pid"; then
    if ours "$pid" "$dir"; then
      kill "$pid"
      for _ in $(seq 1 50); do alive "$pid" || break; sleep 0.1; done
      alive "$pid" && kill -9 "$pid"
      echo "stopped pid $pid"
    else
      echo "pid $pid is not this instance's dashboard; leaving it alone" >&2
    fi
  fi
  local ev; ev="$(cat "$dir/evidence" 2>/dev/null || echo "$EVIDENCE_ROOT/$name-orphan-$(date +%Y%m%d-%H%M%S)")"
  mkdir -p "$ev/instance"
  cp "$dir/server.log" "$ev/instance/" 2>/dev/null || true
  [ -d "$dir/repo/.factory" ] && cp -R "$dir/repo/.factory" "$ev/instance/factory-store"
  [ -f "$dir/repo/.claude/settings.local.json" ] && cp "$dir/repo/.claude/settings.local.json" "$ev/instance/claude-settings.local.json"
  rm -rf "$dir"
  echo "removed $dir"
  echo "evidence kept at $ev"
}

case "${1:-}" in
  launch) shift; cmd_launch "$@" ;;
  doctor) shift; cmd_doctor "$@" ;;
  cli) shift; cmd_cli "$@" ;;
  url) shift; url_of "${1:-main}" ;;
  path) shift; echo "$(inst "${1:-main}")/repo" ;;
  evidence) shift; cat "$(inst "${1:-main}")/evidence" ;;
  cleanup) shift; cmd_cleanup "$@" ;;
  list) ls -1 "$VF_HOME" 2>/dev/null || true ;;
  ""|-h|--help|help) usage ;;
  *) usage; exit 2 ;;
esac
