#!/bin/zsh -il
cd "$(dirname "$0")"
mkdir -p logs
{
  echo "== 1. Find Claude Code =="
  CLAUDE="$(command -v claude)"
  [ -z "$CLAUDE" ] && [ -x "$HOME/.local/bin/claude" ] && CLAUDE="$HOME/.local/bin/claude"
  [ -z "$CLAUDE" ] && [ -x "$HOME/.claude/local/claude" ] && CLAUDE="$HOME/.claude/local/claude"
  if [ -z "$CLAUDE" ]; then
    echo "Claude Code CLI not found. Install it from https://claude.com/claude-code, then run this again."
    exit 1
  fi
  "$CLAUDE" --version

  echo "== 2. Install pstack =="
  "$CLAUDE" plugin marketplace add cursor/plugins
  "$CLAUDE" plugin install pstack@cursor-plugins

  echo "== 3. Install the /verification-factory skill =="
  mkdir -p "$HOME/.claude/skills"
  cp -R kit/verification-factory "$HOME/.claude/skills/"
  ls "$HOME/.claude/skills/verification-factory"

  echo "== 4. Add the factory rules to ~/.claude/CLAUDE.md =="
  touch "$HOME/.claude/CLAUDE.md"
  if grep -q "verification-factory:start" "$HOME/.claude/CLAUDE.md"; then
    cp "$HOME/.claude/CLAUDE.md" "$HOME/.claude/CLAUDE.md.bak"
    RULES_FILE="$PWD/kit/global-rules.md" perl -0pi -e 'BEGIN{local $/; open my $f, "<", $ENV{RULES_FILE} or die; $new = <$f>; $new =~ s/\n\z//} s/<!-- verification-factory:start -->.*?<!-- verification-factory:end -->/$new/s' "$HOME/.claude/CLAUDE.md"
    echo "Updated the factory rules to the latest version. Your old file is saved as ~/.claude/CLAUDE.md.bak"
  else
    cp "$HOME/.claude/CLAUDE.md" "$HOME/.claude/CLAUDE.md.bak"
    printf "\n" >> "$HOME/.claude/CLAUDE.md"
    cat kit/global-rules.md >> "$HOME/.claude/CLAUDE.md"
    echo "Added. Your old file is saved as ~/.claude/CLAUDE.md.bak"
  fi

  echo "== 5. Link the factory command =="
  node --version
  npm link
  factory --help | head -3

  echo "== 6. The factory checks itself =="
  npm test 2>&1 | grep -E "^# (tests|pass|fail)"
  factory run

  echo "== Done. Next: open a new Terminal tab, cd into this folder and run: factory dashboard =="
} 2>&1 | tee logs/install.log
