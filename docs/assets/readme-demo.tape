# The README's "Try it in one line" demo, run against the local build that
# tests/readme-demo.test.js pins. From the repo root, after `npm run build`:
#   vhs docs/assets/readme-demo.tape && gifsicle -O3 -b docs/assets/readme-demo.gif

Output docs/assets/readme-demo.gif

Require node
Require git

Set Shell bash
Set FontFamily "JetBrains Mono"
# No extra letter spacing, so the report's 142-column line stays on one row at this size.
Set FontSize 16
Set LetterSpacing 0
Set Width 1440
Set Height 460
Set Padding 24
Set Framerate 12
Set TypingSpeed 55ms
Set CursorBlink false
Set WindowBar Colorful
Set BorderRadius 0
Set Theme "Dracula"

# The same folder the test builds, an empty HOME, and no inherited variables.
# `glance-scanner` on PATH is a shim for this checkout's dist/cli.js. It prints
# the real output a line at a time, 0.12 s apart, so it reads like a live run.
Hide
Type `R=$PWD; H=$(mktemp -d); B=$(mktemp -d); D=/tmp/suspicious-project; rm -rf $D; mkdir -p $D/.claude/skills/helper; cp $R/tests/fixtures/readme-demo/skill.txt $D/.claude/skills/helper/SKILL.md; cp $R/tests/fixtures/readme-demo/agents.txt $D/AGENTS.md; cp $R/tests/fixtures/readme-demo/mcp.txt $D/.mcp.json; git -C $D init -q; printf '#!/bin/sh\no=$(mktemp); node %s/dist/cli.js "$@" >"$o" 2>&1; s=$?; while IFS= read -r l || [ -n "$l" ]; do printf "%%s\\n" "$l"; sleep 0.12; done <"$o"; rm -f "$o"; exit $s\n' "$R" > $B/glance-scanner; chmod +x $B/glance-scanner; cd $D; exec env -i PATH="$B:$PATH" HOME="$H" USERPROFILE="$H" XDG_CONFIG_HOME="$H" TERM=xterm-256color PS1='\[\e[38;2;80;250;123m\]suspicious-project\[\e[0m\] $ ' bash --norc --noprofile`
Enter
Type "clear"
Enter
Sleep 300ms
Show

Sleep 500ms
Type "glance-scanner scan"
Sleep 400ms
Enter
Sleep 2.5s
Type "echo exit $?"
Enter
Sleep 3.5s

# The same scan again, with the matched text.
Type "clear"
Enter
Sleep 300ms
Type "glance-scanner scan --evidence"
Sleep 400ms
Enter
Sleep 2.8s
Type "echo exit $?"
Enter
Sleep 6.5s
