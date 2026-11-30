#!/bin/sh
# Local, reporting-only hook. No diagnostics, network, or runtime dependencies.
# dump wire format: repeated NUL-terminated triples: state\0session_id\0<state bytes>\0;
# with a since argument, then done\0\0<done.log lines newer than since>\0.
# Milliseconds use seconds * 1000: macOS date has no %N; no Perl dependency.
# PAL_OWNER_HOOK_TTY is the sole test seam (tty override, not a ps override).
# stdin is staged under owner-sessions until session_id is known, then moved
# into that session. Invalid/truncated JSON is silently ignored after draining.
LC_ALL=C
export LC_ALL
umask 077
exec 2>/dev/null
root="$HOME/.pal/owner-sessions"
mode=${1-}
now=$(( $(date +%s) * 1000 ))
alive() {
    case $1 in ''|*[!0-9]*) return 1;; esac
    actual=$(ps -o lstart= -p "$1") || return 1
    [ -n "$actual" ] && [ "$actual" = "$2" ]
}
read_state() {
    IFS= read -r status && IFS= read -r since && IFS= read -r agent &&
    IFS= read -r pid && IFS= read -r started && IFS= read -r cwd && IFS= read -r tool
}
install_config() {
    mkdir -p -m 700 "$root" || return
    if [ "$mode" = install ] && [ "$0" != "$root/hook.sh" ]; then
        cp "$0" "$root/.hook.$$" && chmod 600 "$root/.hook.$$" && mv "$root/.hook.$$" "$root/hook.sh" || return
    fi
    # JXA preserves arbitrary JSON keys/strings (including very long hook
    # commands). Remove only individually marked commands, not their siblings.
    /usr/bin/osascript -l JavaScript - "$mode" "$HOME" "$now-$$" <<'JS' >/dev/null 2>&1
ObjC.import('Foundation');
function run(args) {
    const fm = $.NSFileManager.defaultManager;
    const marker = ': pal-owner-session-hook=1;';
    const common = ['SessionStart','UserPromptSubmit','PermissionRequest','PostToolUse','Stop','SessionEnd'];
    function read(p) {
        const data = fm.contentsAtPath(p);
        if (!data) throw Error('read');
        return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
    }
    function sh(path, list) {
        const task = $.NSTask.alloc.init;
        task.launchPath = path; task.arguments = list; task.launch; task.waitUntilExit;
        return task.terminationStatus === 0;
    }
    // Stage both files first: a bad second file must not leave the first changed.
    const plans = ['claude','codex'].map(kind => {
        const dir = args[1] + '/.' + kind;
        const path = dir + (kind === 'claude' ? '/settings.json' : '/hooks.json');
        const exists = fm.fileExistsAtPath(path);
        const original = exists ? read(path) : null;
        const value = exists ? JSON.parse(original) : {};
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('config');
        if (value.hooks === undefined) value.hooks = {};
        if (!value.hooks || typeof value.hooks !== 'object' || Array.isArray(value.hooks)) throw Error('hooks');
        for (const event of Object.keys(value.hooks)) {
            const entries = value.hooks[event];
            if (!Array.isArray(entries)) throw Error('event');
            value.hooks[event] = entries.flatMap(entry => {
                if (entry && typeof entry.command === 'string' && entry.command.startsWith(marker)) return [];
                if (!entry || !Array.isArray(entry.hooks)) return [entry];
                const kept = entry.hooks.filter(h => !(h && typeof h.command === 'string' && h.command.startsWith(marker)));
                if (kept.length === entry.hooks.length) return [entry];
                return kept.length ? [Object.assign({}, entry, {hooks: kept})] : [];
            });
        }
        if (args[0] === 'install') {
            for (const event of common.concat(kind === 'claude' ? ['PostToolUseFailure','StopFailure'] : [])) {
                const command = marker + ' PAL_HOOK_AGENT_PID="$PPID" /bin/sh "$HOME/.pal/owner-sessions/hook.sh" ' + kind + ' >/dev/null 2>&1; exit 0';
                (value.hooks[event] || (value.hooks[event] = [])).push({matcher:'', hooks:[{type:'command',command:command,timeout:5}]});
            }
        }
        return {dir, path, exists, original, text: JSON.stringify(value, null, 2) + '\n', backup: path + '.pal-backup-' + args[2]};
    }).filter(plan => plan.exists || args[0] === 'install');
    const done = [];
    try {
        for (const plan of plans) {
            if (!fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(plan.dir, true, $({NSFilePosixPermissions:448}), null)) throw Error('mkdir');
            if (plan.exists && !fm.copyItemAtPathToPathError(plan.path, plan.backup, null)) throw Error('backup');
            const tmp = plan.path + '.pal-tmp-' + args[2];
            if (!$(plan.text).writeToFileAtomicallyEncodingError(tmp, true, $.NSUTF8StringEncoding, null)) throw Error('write');
            fm.setAttributesOfItemAtPathError($({NSFilePosixPermissions:384}), tmp, null);
            // Someone (Claude Code, codex, another install) wrote it meanwhile: keep theirs.
            const now = fm.fileExistsAtPath(plan.path) ? read(plan.path) : null;
            if (now !== plan.original) { fm.removeItemAtPathError(tmp, null); throw Error('changed'); }
            // POSIX rename replaces atomically; Foundation move does not overwrite.
            if (!sh('/bin/mv', [tmp, plan.path])) throw Error('rename');
            done.push(plan);
        }
    } catch (error) {
        for (const plan of done) {
            if (plan.exists) sh('/bin/cp', [plan.backup, plan.path]); else fm.removeItemAtPathError(plan.path, null);
        }
        throw error;
    }
}
JS
}
case $mode in
install|uninstall) install_config; exit $?;;
dump)
    case ${2-0} in ''|*[!0-9]*) exit 0;; esac
    for dir in "$root"/*; do
        # Check and print one copy: the hook may replace or remove state meanwhile.
        snap="$root/.dump.$$"
        cp "$dir/state" "$snap" 2>/dev/null || continue
        read_state < "$snap" || { rm -f "$snap"; continue; }
        case $status in working|waiting) alive "$pid" "$started" || { rm -f "$snap"; continue; };; done) :;; *) rm -f "$snap"; continue;; esac
        printf 'state\000%s\000' "${dir##*/}"
        cat "$snap"
        printf '\000'
        rm -f "$snap"
    done
    if [ "$#" -gt 1 ]; then
        printf 'done\000\000'
        awk -F '\t' -v since="$2" '$1 ~ /^[0-9]+$/ && $1 + 0 > since + 0' "$root/done.log"
        printf '\000'
    fi
    exit 0;;
claude|codex) :;;
*) exit 0;;
esac
# Everything except dump is silent, even failed utility invocations.
exec >/dev/null
# pal's own sessions and aiw's executors: drain stdin and leave at once.
if [ -n "${PAL_AGENT_TOKEN+x}" ] || [ "${AIW_NESTED-}" = 1 ]; then cat >/dev/null; exit 0; fi
[ -d "$root" ] || mkdir -p -m 700 "$root" || exit 0
input="$root/.input.$$"
work="$root/.fields.$$"
# Each process costs ~3 ms on macOS; the fast path below spawns as few as it can.
trap 'rm -rf "$input" "$work"' 0
head -c 1048576 > "$input"
cat >/dev/null
# PostToolUse runs after every tool call: read the session ID and event from the
# input's head without plutil, and leave unless that session waits on approval.
# Anything the pattern misses falls through to the full parse below.
quick=$(awk '{
  if (!e && match($0, /"hook_event_name" *: *"[A-Za-z]+"/)) { e=substr($0, RSTART, RLENGTH); sub(/.*: *"/, "", e); sub(/"$/, "", e) }
  if (!i && match($0, /"session_id" *: *"[A-Za-z0-9._-]+"/)) { i=substr($0, RSTART, RLENGTH); sub(/.*: *"/, "", i); sub(/"$/, "", i) }
  if ((e && i) || NR > 40) exit
} END { if (e && i) print e " " i }' "$input")
case $quick in "PostToolUse "*|"PostToolUseFailure "*)
    qsid=${quick#* }
    case $qsid in .|..) ;; *)
        old=; [ ! -f "$root/$qsid/state" ] || IFS= read -r old < "$root/$qsid/state"
        [ "$old" = waiting ] || exit 0;;
    esac;;
esac
if [ "$(wc -c < "$input")" -ge 1048576 ]; then
# If capped in the middle of a field, retain completed top-level fields only.
head -c 65536 "$input" | awk 'BEGIN { RS="\0" } {
 s=$0; quoted=0; escape=0; depth=0; last=0
 count=split(s, chars, "")
 for(i=1;i<=count;i++) {
 c=chars[i]
 if(quoted) { if(escape) escape=0; else if(c=="\\") escape=1; else if(c=="\"") quoted=0 }
 else if(c=="\"") quoted=1
 else if(c=="{" || c=="[") depth++
 else if(c=="}" || c=="]") depth--
 else if(c=="," && depth==1) last=i
 }
 if(depth!=0 || quoted) { if(last) printf "%s}",substr(s,1,last-1) }
 else printf "%s",s
}' > "$input.repaired"
mv "$input.repaired" "$input"
fi
# Two extracts allow PostToolUse to exit before any other parsing or ps calls.
sid=$(plutil -extract session_id raw -expect string -o - "$input") || exit 0
case $sid in ''|.|..|*[!A-Za-z0-9._-]*) exit 0;; esac
dir="$root/$sid"
mkdir -p -m 700 "$dir" || exit 0
event=$(plutil -extract hook_event_name raw -expect string -o - "$input") || exit 0
if [ "$event" = PostToolUse ]; then
    IFS= read -r old < "$dir/state"
    [ "$old" = waiting ] || exit 0
fi
[ ! -f "$dir/skip" ] || exit 0
mkdir -m 700 "$work" || exit 0
# One XML conversion supplies all remaining fields, keeping plutil calls <= 4.
# Parse plist's XML tokens, not JSON text; decode entities only after tokenizing.
plutil -convert xml1 -o - "$input" | awk -v out="$work" '
BEGIN { RS="<"; depth=0 }
function decode(s) { gsub(/&lt;/,"<",s); gsub(/&gt;/,">",s); gsub(/&quot;/,"\"",s); gsub(/&apos;/,"\047",s); gsub(/&amp;/,"\\&",s); return s }
function path( i,p) { p=""; for(i=1;i<=depth;i++) p=p (p==""?"":".") names[i]; return p }
{
  end=index($0,">"); if(!end) next; tag=substr($0,1,end-1); text=substr($0,end+1)
  if(tag=="key") key=decode(text)
  else if(tag=="dict" || tag=="array") { depth++; names[depth]=(depth==1?"":key); key=""; if(tag=="array") arrays[depth]=1 }
  else if(tag=="/dict" || tag=="/array") { delete arrays[depth]; depth-- }
  else if(tag=="string" || tag=="string/" || tag=="integer" || tag=="true/" || tag=="false/" || tag=="real") {
    p=path(); sub(/^\./,"",p); p=p (p==""?"":".") key
    if(p=="agent_id") print "yes" > (out "/nested")
    file=""
    if(p=="cwd") file="cwd"
    if(p=="tool_name") file="tool"
    if(p=="tool_input.command") file="command"
    if(p=="tool_input.file_path") file="file"
    if(p=="tool_input.questions..question" || p=="tool_input.questions.question") file="question"
    if(p=="last_assistant_message") file="message"
    if(p=="transcript_path") file="transcript.in"
    if(file!="" && !seen[file]++) printf "%s",decode(text) > (out "/" file)
    key=""
  }
}'
[ ! -f "$work/nested" ] || exit 0
# Presence of agent_id of any type (including dict/array/null) also skips.
plutil -type agent_id "$input" >/dev/null 2>&1 && exit 0
pid=${PAL_HOOK_AGENT_PID-$PPID}
case $pid in ''|*[!0-9]*) exit 0;; esac
tty=$(ps -o tty= -p "$pid")
# Only this override is provided for tests; ps failure alone never means skip.
if [ "${PAL_OWNER_HOOK_TTY+x}" ]; then tty=$PAL_OWNER_HOOK_TTY; fi
tty=$(printf '%s' "$tty" | tr -d ' \n')
if [ "$tty" = '??' ]; then : > "$dir/skip"; exit 0; fi
# The session's transcript, for the App's conversation view: an absolute
# .jsonl path on one line, written only when it changed, never removed.
if [ -f "$work/transcript.in" ]; then
    path=; extra=; previous=
    { IFS= read -r path; IFS= read -r extra; } < "$work/transcript.in"
    case $path in /*.jsonl) [ -z "$extra" ] && [ "${#path}" -le 1024 ] || path=;; *) path=;; esac
    case $path in *[[:cntrl:]]*) path=;; esac
    [ -z "$path" ] || { IFS= read -r previous < "$dir/transcript"; } 2>/dev/null || :
    if [ -n "$path" ] && [ "$previous" != "$path" ]; then printf '%s\n' "$path" > "$work/transcript"; fi
fi
set -- "$input"
[ ! -f "$work/transcript" ] || set -- "$@" "$work/transcript"
mv "$@" "$dir" || exit 0
input="$dir/.input.$$"
started=$(ps -o lstart= -p "$pid")
cwd=$(tr '\n\r' '  ' < "$work/cwd")
# A session belongs to the directory it started in (老板 2026-10-29), not to
# wherever the agent's cd took it: Claude's CLAUDE_PROJECT_DIR is that start,
# else the first directory recorded for the session stays.
if [ -f "$dir/state" ]; then
    first=; { read -r _; read -r _; read -r _; read -r _; read -r _; IFS= read -r first; } < "$dir/state"
    [ -z "$first" ] || cwd=$first
fi
case ${CLAUDE_PROJECT_DIR-} in /*) cwd=$(printf '%s' "$CLAUDE_PROJECT_DIR" | tr '\n\r' '  ');; esac
tool=$(tr '\n\r' '  ' < "$work/tool")
status=; since=$now
if [ -f "$dir/state" ]; then
    # Retain only status/since; SessionStart refreshes metadata, never status.
    { IFS= read -r status; IFS= read -r since; } < "$dir/state"
fi
body=
case $event in
SessionStart)
    cleaned=0; [ ! -f "$root/.cleaned" ] || cleaned=$(cat "$root/.cleaned")
    case $cleaned in ''|*[!0-9]*) cleaned=0;; esac
    if [ $((now - cleaned)) -gt 3600000 ]; then
        printf '%s\n' "$now" > "$root/.cleaned.$$"; mv "$root/.cleaned.$$" "$root/.cleaned"
        # In the background: one ps per session must not hold up the agent's start.
        ( trap - 0
          for stale in "$root"/*; do
            [ -f "$stale/state" ] || continue
            ( read_state < "$stale/state" || exit 0
              case $since in ''|*[!0-9]*) exit 0;; esac
              if [ $((now - since)) -gt 259200000 ] || ! alive "$pid" "$started"; then rm -rf "$stale"; fi )
          done ) </dev/null >/dev/null 2>&1 &
    fi
    [ -n "$status" ] || exit 0
    [ -f "$dir/state" ] || exit 0
    # Preserve body and tool when refreshing metadata.
    tool=$(sed -n '7p' "$dir/state"); tail -n +8 "$dir/state" > "$work/body";;
UserPromptSubmit) status=working; since=$now;;
PermissionRequest)
    status=waiting; since=$now
    case $tool in Bash) body=command;; AskUserQuestion) body=question;; *) body=file;; esac;;
PostToolUse|PostToolUseFailure) [ "$status" = waiting ] || exit 0; status=working; since=$now;;
Stop) status=done; since=$now; body=message;;
StopFailure) status=done; since=$now; printf '出错停下' > "$work/body";;
SessionEnd) rm -rf "$dir"; exit 0;;
*) exit 0;;
esac
[ -z "$body" ] || head -c 2000 "$work/$body" > "$work/body"
[ -f "$work/body" ] || : > "$work/body"
state="$dir/.state.$$"
{ printf '%s\n' "$status" "$since" "$mode" "$pid" "$started" "$cwd" "$tool"; head -c 2000 "$work/body"; } > "$state" && mv "$state" "$dir/state"
case $event in Stop|StopFailure)
    repo=${cwd##*/}
    printf '%s\t%s\t%s\t%.200s\n' "$now" "$sid" "$mode" "$repo" >> "$root/done.log"
    size=$(wc -c < "$root/done.log")
    if [ "$size" -gt 262144 ]; then
        # The cut lands mid-line: drop that partial first line.
        tail -c 65536 "$root/done.log" | sed 1d > "$root/.done.$$" && mv "$root/.done.$$" "$root/done.log"
    fi;;
esac
exit 0
