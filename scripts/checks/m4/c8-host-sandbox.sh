#!/usr/bin/env bash
# Check C8 (M4 spec, risks S5 to S8): can the host run the sandbox of the
# spec? State: ran on the host on 2026-11-30, every probe passed. The
# results are in section 3.1 of the spec.
#
# Run it on the host, as the account of the service, with no sudo:
#
#   bash scripts/checks/m4/c8-host-sandbox.sh [image]
#
# It needs rootless Podman, and outbound HTTPS to a container registry for
# the first pull of the image (default: docker.io/library/debian:13-slim).
# It starts one container, runs the probes and removes the container. It
# prints no hostname and no address, so the report can go into the spec.
#
# Each line starts with FACT (a value to record), PASS, FAIL, or SKIP.

set -uo pipefail

image="${1:-docker.io/library/debian:13-slim}"
name="m4-check-c8-$$"
work="$(mktemp -d)"
cleanup() {
  podman rm -f "$name" >/dev/null 2>&1
  podman volume rm -f "$name-vol" >/dev/null 2>&1
  [ -n "${server_pid:-}" ] && kill "$server_pid" 2>/dev/null
  rm -rf "$work"
}
trap cleanup EXIT

fact() { echo "FACT  $1: $2"; }
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; }
skip() { echo "SKIP  $1"; }
have() { command -v "$1" >/dev/null 2>&1; }
version() { have "$1" && "$@" 2>/dev/null | head -1 || echo "not installed"; }

# --- Facts about the host -------------------------------------------------

fact "kernel" "$(uname -sr)"
fact "podman" "$(version podman --version)"
fact "crun" "$(version crun --version)"
fact "runsc (gVisor)" "$(version runsc --version)"
fact "bubblewrap" "$(version bwrap --version)"
fact "cgroup version" \
  "$([ -f /sys/fs/cgroup/cgroup.controllers ] && echo 2 || echo 1)"
fact "KVM device" "$([ -e /dev/kvm ] && echo present || echo absent)"
fact "memory total MiB" \
  "$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
fact "memory available MiB" \
  "$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)"
fact "processors" "$(nproc)"
fact "sub-uid range of this account" \
  "$(grep -c "^$(id -un):" /etc/subuid 2>/dev/null || echo 0) line(s)"
fact "linger" \
  "$(loginctl show-user "$(id -un)" --property=Linger 2>/dev/null || echo unknown)"
fact "XDG_RUNTIME_DIR" \
  "$([ -n "${XDG_RUNTIME_DIR:-}" ] && [ -w "$XDG_RUNTIME_DIR" ] && echo "set and writable" || echo "unset or not writable")"
delegated="/sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers"
fact "controllers delegated to this account" \
  "$(cat "$delegated" 2>/dev/null || echo "no user manager")"

if ! have podman; then
  fail "podman is installed"
  exit 1
fi

graphroot="$(podman info --format '{{.Store.GraphRoot}}' 2>/dev/null)"
fact "storage driver" "$(podman info --format '{{.Store.GraphDriverName}}')"
fact "file system of the container storage" \
  "$(stat -f -c %T "$graphroot" 2>/dev/null || echo unknown)"
fact "disk available for containers GiB" \
  "$(df -BG --output=avail "$graphroot" 2>/dev/null | tail -1 | tr -d ' G')"
fact "cgroup manager" "$(podman info --format '{{.Host.CgroupManager}}')"
fact "rootless" "$(podman info --format '{{.Host.Security.Rootless}}')"
fact "rootless network" \
  "$(podman info --format '{{.Host.RootlessNetworkCmd}}' 2>/dev/null || echo unknown)"

# --- The sandbox container ------------------------------------------------

# A server on the loopback of the host stands for Postgres and the service.
canary="M4-HOST-CANARY-$$"
if have python3; then
  mkdir -p "$work/www" && echo "$canary" > "$work/www/index.html"
  (cd "$work/www" && exec python3 -m http.server 18473 --bind 127.0.0.1) \
    >/dev/null 2>&1 &
  server_pid=$!
fi

podman volume create "$name-vol" >/dev/null
if podman run -d --name "$name" \
  --network none \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory 256m --memory-swap 256m --cpus 2 --pids-limit 200 \
  --user 1000:1000 --read-only --tmpfs /tmp:rw,size=64m \
  -v "$name-vol:/work" \
  "$image" sleep 600 >"$work/run.out" 2>&1; then
  pass "a container starts with no network, no capability, and limits on memory, CPU and processes"
else
  fail "a container starts with the limits: $(tail -1 "$work/run.out")"
  echo "The other probes need the container. Fix the line above first."
  exit 1
fi

inside() { podman exec "$name" sh -c "$1" 2>&1; }

fact "user in the container" "$(inside 'id -u')"
fact "the root of the container maps to host uid" \
  "$(podman top "$name" huser 2>/dev/null | tail -1 | tr -d ' ')"

# Network: nothing may be reachable.
if inside 'cat < /dev/tcp/127.0.0.1/18473' >/dev/null 2>&1 \
  || inside 'cat < /dev/tcp/169.254.1.2/18473' >/dev/null 2>&1; then
  fail "the container cannot reach a service on the loopback of the host"
else
  pass "the container cannot reach a service on the loopback of the host"
fi
if inside 'getent hosts example.com' >/dev/null 2>&1; then
  fail "the container resolves no name"
else
  pass "the container resolves no name"
fi

# The file system of the host.
# With two folders, ls prints a header for each even when both are empty, so
# count the entries alone.
if inside "ls -A /srv /home 2>/dev/null | grep -v ':\$' | grep -v '^\$'" | grep -q .; then
  fail "the container sees no home or service folder of the host"
else
  pass "the container sees no home or service folder of the host"
fi
if inside 'touch /usr/x' >/dev/null 2>&1; then
  fail "the root file system is read-only"
else
  pass "the root file system is read-only"
fi

# Memory: a command that takes more than the limit dies, and the container
# lives. The shell holds 400 MiB in a variable: a pipe into `tail` streams
# and never holds the data. A 40 MiB command must still work.
inside 'x=$(head -c 40m /dev/zero | tr "\0" a); echo "small=${#x}"' \
  >"$work/oom.out"
inside 'x=$(head -c 400m /dev/zero | tr "\0" a); echo "exit=0"' \
  >>"$work/oom.out"
if [ "$(podman inspect -f '{{.State.Running}}' "$name")" = "true" ] \
  && grep -q "small=41943040" "$work/oom.out" \
  && ! grep -q "exit=0" "$work/oom.out"; then
  pass "a command over the memory limit dies, and the container lives ($(tr '\n' ' ' <"$work/oom.out"))"
else
  fail "a command over the memory limit dies, and the container lives ($(tr '\n' ' ' <"$work/oom.out"))"
fi

# Processes.
# The image has no pkill, and its error would join the count, so the count
# is the last line.
forks="$(inside 'i=0; while [ $i -lt 400 ]; do sleep 30 & i=$((i+1)); done 2>&1 | grep -c -i "fork\|resource"' | tail -1)"
[ "${forks:-0}" -gt 0 ] && pass "the process limit stops a fork loop" \
  || fail "the process limit stops a fork loop"

# A command that outlives the process that started it. The spec keeps a
# command alive across a restart of the service.
( podman exec -d "$name" sh -c 'sleep 8; echo finished > /work/detached.out' ) &
starter=$!
sleep 1
kill -9 "$starter" 2>/dev/null
sleep 10
if [ "$(inside 'cat /work/detached.out')" = "finished" ]; then
  pass "a detached command ends after its starter was killed"
else
  fail "a detached command ends after its starter was killed"
fi

# Where the container lives in the cgroup tree. With KillMode=control-group,
# systemd kills what is in the cgroup of the service at a stop.
conmon="$(podman inspect -f '{{.State.ConmonPid}}' "$name")"
mine="$(cut -d: -f3 /proc/self/cgroup)"
theirs="$(cut -d: -f3 "/proc/$conmon/cgroup" 2>/dev/null)"
fact "cgroup of this shell" "$mine"
fact "cgroup of the container monitor" "$theirs"
case "$theirs" in
  "$mine"*) fail "the container is outside the cgroup of its starter (a stop of the service would kill it)" ;;
  *) pass "the container is outside the cgroup of its starter" ;;
esac

# Disk: a volume with a size limit.
if podman volume create --opt type=tmpfs --opt device=tmpfs \
  --opt o=size=32m "$name-cap" >/dev/null 2>&1; then
  out="$(podman run --rm --network none -v "$name-cap:/cap" "$image" \
    sh -c 'head -c 64m /dev/zero > /cap/big 2>&1; echo "exit=$?"' 2>&1 | tail -1)"
  podman volume rm -f "$name-cap" >/dev/null 2>&1
  [ "$out" != "exit=0" ] && pass "a tmpfs volume enforces its size ($out)" \
    || fail "a tmpfs volume enforces its size ($out)"
else
  skip "a tmpfs volume with a size limit could not be made"
fi
fact "size limit on a disk volume" \
  "needs xfs with prjquota, or btrfs: see the file system fact above"

# gVisor, if it is there.
if have runsc; then
  if podman run --rm --runtime runsc --network none "$image" echo ok \
    >"$work/runsc.out" 2>&1; then
    pass "a container runs under gVisor"
  else
    fail "a container runs under gVisor: $(tail -1 "$work/runsc.out")"
  fi
else
  skip "gVisor is not installed"
fi

# Start time of one command, for the cost of a call.
start=$(date +%s%N)
inside 'true' >/dev/null
fact "one exec of a command, ms" "$(( ($(date +%s%N) - start) / 1000000 ))"
