# The wrapper of one command in the sandbox (M4 6.5), and the only code that
# knows the record of a command under /work/logs/<callId>:
#
#   output  what the command wrote to stdout and stderr
#   pid     one line: the process id of its wrapper, and the start time of it
#   exit    one line, written last: the exit code, 1 or 0 for "killed at the
#           time limit", and the duration in milliseconds
#
# podman.ts gives this text to `sh -c`, and again as the first argument,
# because `start` runs it a second time in a new session:
#
#   sh -c "$text" sh "$text" start <dir> <seconds> <command>
#   sh -c "$text" sh "$text" status <dir>
#   sh -c "$text" sh "$text" kill <dir>
#   sh -c "$text" sh "$text" kill-all <logs dir>
#
# A wrapper leads its own session, so every process of its command is in that
# session, also one with a process group of its own, as under `timeout`. A
# process that calls `setsid` leaves it, and only `kill-all` reaches that one.
# `kill-all` also ends the attached `claude` and all that it started, but not
# another `podman exec` of the service, as a status, a file read or a second
# kill.
#
# The wrapper uses only shell builtins after it starts the command. At the
# process limit no fork works, and the shell exits at the first one that fails.

set -eu
script=$1
action=$2
shift 2

# The most output that a status gives: the start and the end of the log.
head_bytes=131072
tail_bytes=262144

# Sets state, ppid, sid and born (the start time) of process $1. Its name may
# hold spaces and brackets, so the fields start after the last bracket.
look() {
  stat=
  while read -r part; do
    stat="$stat $part"
  done 2> /dev/null < "/proc/$1/stat"
  [ -n "$stat" ] || return 1
  # Numbers and one letter, so there is nothing to expand.
  set -- ${stat##*) }
  state=$1 ppid=$2 sid=$4 born=${20}
}

# Is the wrapper of the record in $1 alive? The start time tells it from a new
# process with the same id after a restart.
alive() {
  read -r wrapper started 2> /dev/null < "$1/pid" || return 1
  look "$wrapper" && [ "$born" = "$started" ] && [ "$state" != Z ]
}

# Reads the exit record in $1. A line that is not complete does not count.
ended() {
  read -r code late ms 2> /dev/null < "$1/exit"
}

# Sets now: the time since the host started, in hundredths of a second.
clock() {
  read -r up idle < /proc/uptime
  hundredths=${up#*.}
  now=$((${up%.*} * 100 + ${hundredths#0}))
}

# Kills each process that the test in the arguments picks, with its id in p.
# It stops them all before it kills the first one: a shell whose child dies
# must not run its next command. It looks again until it finds no new one,
# because a process can fork during a look.
sweep() {
  frozen=
  pass=0
  while [ "$pass" -lt 100 ]; do
    found=
    for entry in /proc/[0-9]*; do
      p=${entry#/proc/}
      case " $frozen " in *" $p "*) continue ;; esac
      look "$p" && [ "$state" != Z ] && "$@" || continue
      kill -s STOP "$p" 2> /dev/null || continue
      frozen="$p $frozen"
      found=1
    done
    [ -n "$found" ] || break
    pass=$((pass + 1))
  done
  # One that ended on its own makes `kill` fail, and the others still die.
  [ -z "$frozen" ] || kill -s KILL $frozen 2> /dev/null || :
}

# A process of the command whose wrapper is $1, but not the wrapper.
of_command() {
  [ "$sid" = "$1" ] && [ "$p" != "$1" ]
}

# A process to end at a kill of the run: any but those of the container
# itself (session 1), those of this kill (session $mine), and those of a
# `podman exec` or a helper container of the service, as a status, a file
# read or a second kill. Podman starts those from outside, so the leader of
# their session has no parent in the container (ppid 0). No process of the
# run can make such a session. The attached `claude` (M4 6.3) is one too, and
# its leader has the marker AGENTS_ATTACHED=1 in its env from podman.ts, so it
# dies with every process that it started. A process of the run cannot
# remove the marker: with the Yama ptrace scope of 1 it cannot trace `claude`,
# its ancestor. A record in the volume, which it can write, would not do.
# The verdict on each session is kept, as the env read forks.
stray() {
  [ "$sid" != 1 ] && [ "$sid" != "$mine" ] || return 1
  case " $spared " in *" $sid "*) return 1 ;; esac
  case " $doomed " in *" $sid "*) return 0 ;; esac
  leader=$sid
  if look "$leader" && [ "$ppid" = 0 ] && [ "$state" != Z ] &&
    ! attached "$leader"; then
    spared="$spared $leader"
    return 1
  fi
  doomed="$doomed $leader"
}

# Is process $1 the leader of the attached session? Each env pair ends in a
# zero byte. A process that Podman starts has an env to read only after its
# exec, so a read that fails is tried again for 1 s. An env that stays closed
# counts as attached: a failed read kills and never spares.
attached() {
  reads=0
  until pairs=$(tr '\0' '\n' < "/proc/$1/environ" 2> /dev/null); do
    [ "$reads" -lt 100 ] && look "$1" && [ "$state" != Z ] || return 0
    sleep 0.01
    reads=$((reads + 1))
  done
  case "
$pairs
" in
    *"
AGENTS_ATTACHED=1
"*) return 0 ;;
  esac
  return 1
}

# Kills the command of the record in $1 and waits for its wrapper to write the
# exit record, so a status after a kill reads the end. A command that is about
# to start is not there at the first look.
stop() {
  tries=0
  while ! ended "$1" && alive "$1"; do
    [ "$tries" -lt 500 ] || return 1
    sweep of_command "$wrapper"
    sleep 0.01
    tries=$((tries + 1))
  done
}

# The last step of a wrapper, with the exit code of its command in $1.
finish() {
  clock
  late=0
  # 137 is also the code of a command that the memory limit or a user of
  # `kill` ended, so the clock decides.
  if [ "$1" -eq 137 ] && [ $((now - begun)) -ge $((limit * 100)) ]; then
    late=1
    # `timeout` kills its process group only.
    sweep of_command $$
  fi
  echo "$1 $late $(((now - begun) * 10))" > "$dir/exit"
}

# A kill from a second container of a run must see the processes of that run
# and no others.
in_sandbox() {
  read -r one < /proc/1/comm
  [ "$one" = podman-init ] || {
    echo "not the processes of a sandbox: process 1 is $one" >&2
    exit 1
  }
}

case $action in
  start)
    dir=$1
    mkdir -p "$dir"
    rm -f "$dir/pid" "$dir/exit"
    : > "$dir/output"
    # In the background and in its own session, so the exec ends at once and
    # the command goes on. An error of the wrapper goes to the log.
    setsid sh -c "$script" sh "$script" run "$@" \
      < /dev/null > /dev/null 2>> "$dir/output" &
    # Return when the record names the wrapper: a status then says "running".
    tries=0
    while [ ! -s "$dir/pid" ]; do
      [ "$tries" -lt 1000 ] || {
        echo "the wrapper did not start" >&2
        exit 1
      }
      sleep 0.01
      tries=$((tries + 1))
    done
    ;;
  run)
    dir=$1 limit=$2 command=$3
    clock
    begun=$now
    trap 'finish "$?"' EXIT
    look $$
    echo "$$ $born" > "$dir/pid"
    timeout -s KILL "$limit" sh -c "$command" \
      < /dev/null >> "$dir/output" 2>&1 &
    # The shell writes "Killed" for a command that a signal ended, and that
    # is not output of the command.
    wait "$!" 2> /dev/null && code=0 || code=$?
    exit "$code"
    ;;
  status)
    dir=$1
    if [ ! -d "$dir" ]; then
      echo none
      exit 0
    fi
    # The wrapper can end between the two looks, so the exit record is read
    # again.
    if ended "$dir"; then
      echo "ended $code $late $ms"
    elif alive "$dir"; then
      echo running
    elif ended "$dir"; then
      echo "ended $code $late $ms"
    else
      echo lost
    fi
    [ -f "$dir/output" ] || exit 0
    size=$(wc -c < "$dir/output")
    # The second line is "<from> <count>": the last <count> bytes of what
    # follows are the log from byte <from>. The live view goes on from there.
    if [ "$size" -le $((head_bytes + tail_bytes)) ]; then
      echo "0 $((head_bytes + tail_bytes))"
      # Not `cat`: a command that still writes must not pass the bound.
      head -c $((head_bytes + tail_bytes)) "$dir/output"
    else
      from=$((size - tail_bytes))
      echo "$from $tail_bytes"
      head -c "$head_bytes" "$dir/output"
      printf '\n[%s bytes are cut here. The full output is in %s/output]\n' \
        $((from - head_bytes)) "$dir"
      # From that byte, also when the log grew after the read of its size.
      tail -c +$((from + 1)) "$dir/output" | head -c "$tail_bytes"
    fi
    ;;
  kill)
    in_sandbox
    stop "$1" || {
      echo "the command in $1 still runs" >&2
      exit 1
    }
    ;;
  kill-all)
    in_sandbox
    look $$
    mine=$sid
    spared=
    doomed=
    left=0
    for dir in "$1"/*; do
      stop "$dir" || left=1
    done
    sweep stray
    [ "$left" -eq 0 ] || {
      echo "a command still runs" >&2
      exit 1
    }
    ;;
  *)
    echo "unknown action $action" >&2
    exit 2
    ;;
esac
