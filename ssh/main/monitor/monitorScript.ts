// ──────────────────────────────────────────────
// The shell script the Monitor runs on a server.
//
// One long-lived `sh -s` on an exec channel prints a delimited sample every
// interval — no agent to install, no channel per sample. Everything is read
// from /proc, so it needs Linux, and nothing but POSIX sh, find, awk and ps
// (procps or busybox).
// ──────────────────────────────────────────────

/** Every Nth sample carries user and command lines (cached by pid in between). */
export const PS_EVERY = 5;

/**
 * One /proc/<pid>/stat line → `pid ppid utime stime rss comm`. Fields are counted
 * after the greedy match up to the last ") ", since `comm` may contain both.
 * `comm` (the kernel's name for the process, at most 15 characters) comes last,
 * as it may hold spaces; control characters in it are replaced, so one cannot
 * break the line or fake a marker.
 */
export const PS_AWK =
  '{ if (!match($0, /.*\\) /)) next; i = index($0, "("); c = substr($0, i + 1, RLENGTH - i - 2); split(substr($0, RSTART + RLENGTH), f, " "); gsub(/[\\001-\\037\\177]/, "?", c); print $1, f[2], f[12], f[13], f[22], c }';

/** The interval, forced into the whole seconds 1–60 — it is the only thing substituted. */
export function clampInterval(seconds: unknown): number {
  const n = Math.round(Number(seconds));
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 60) : 2;
}

/**
 * The script, sent on the channel's stdin (so it never shows in `ps` and needs
 * no quoting). Sections:
 *
 * - `@@UNSUPPORTED` — no /proc/stat: not Linux; the script ends.
 * - `@@INFO` once — the script's own pid (its helpers are left out of the
 *   process list), `uname -srm`, the OS name, CPU count, page size, CLK_TCK.
 * - per sample, `@@S` … `@@E` — uptime + loadavg, the first /proc/stat line,
 *   meminfo, net/dev, df, then `@@PS`: `pid ppid utime stime rss(pages) comm`
 *   per process. `find -exec cat … +` batches arguments, so tens of thousands of
 *   pids never hit ARG_MAX the way a bare /proc/[0-9]*\/stat glob would; `cat`
 *   (not awk: mawk gives up on the whole batch when one process exits
 *   mid-scan) reads them, and awk trims each line remotely. `comm` can hold
 *   spaces and ")", so fields are counted after its last ") " — the greedy
 *   match, not index(), which finds the first. `@@PSX` (every PS_EVERY samples) is
 *   `ps -eo pid=,user=,args=`. `df -l` keeps stalled network mounts out, under
 *   coreutils' `timeout` in case one still hangs. busybox's `timeout` is left out: it forks a
 *   watcher that outlives the call, re-parented to init, so it showed up in the process list; and
 *   its `df` lacks -l, hence the fallback.
 */
export function monitorScript(intervalSeconds: number): string {
  const interval = clampInterval(intervalSeconds);
  return `export LC_ALL=C
[ -r /proc/stat ] || { echo '@@UNSUPPORTED'; exit 0; }
echo '@@INFO'; echo "$$"; uname -srm
(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || echo
n=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null); echo "\${n:-1}"
n=$(getconf PAGESIZE 2>/dev/null); echo "\${n:-4096}"
n=$(getconf CLK_TCK 2>/dev/null); echo "\${n:-100}"
t=; timeout --version >/dev/null 2>&1 && t='timeout 2'
n=0
while :; do
  echo '@@S'; cat /proc/uptime /proc/loadavg
  echo '@@CPU'; head -n1 /proc/stat
  echo '@@MEM'; cat /proc/meminfo
  echo '@@NET'; cat /proc/net/dev
  echo '@@DF'; $t df -kPl 2>/dev/null || df -kP 2>/dev/null
  echo '@@PS'
  find /proc -maxdepth 2 -path '/proc/[0-9]*/stat' -exec cat {} + 2>/dev/null | awk '${PS_AWK}'
  if [ $((n % ${PS_EVERY})) -eq 0 ]; then echo '@@PSX'; ps -eo pid=,user=,args= 2>/dev/null | cut -c1-300; fi
  n=$((n + 1)); echo '@@E'; sleep ${interval}
done
`;
}
