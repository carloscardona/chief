#!/bin/zsh
# Start Chief when you log in, and restart it if it stops, so schedules keep running.
# Usage: scripts/autostart.sh install | remove | status | logs
set -e
LABEL=local.chief
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="${0:A:h:h}"
LOG_DIR="${CHIEF_HOME:-$HOME/.chief}/logs"
DOMAIN="gui/$(id -u)"

case "$1" in
  install)
    mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
    NPM="$(command -v npm)"
    [[ -n "$NPM" ]] || { echo "npm not found on PATH"; exit 1; }
    # launchd starts with a bare PATH; keep yours so Chief can find claude, codex and lms.
    cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NPM</string><string>run</string><string>dev</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$PATH</string>
    <key>HOME</key><string>$HOME</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOG_DIR/chief.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/chief.log</string>
</dict>
</plist>
EOF
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "Chief will now start at login and restart if it stops."
    echo "Logs: $LOG_DIR/chief.log"
    echo "If Chief is also running in a terminal, stop that copy; this one takes over within 30 seconds."
    ;;
  remove)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Chief no longer starts at login, and the background copy has been stopped."
    ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
      launchctl print "$DOMAIN/$LABEL" | grep -E '^\s*(state|pid|last exit code)' || true
    else
      echo "Not installed."
    fi
    ;;
  logs)
    tail -n 50 -f "$LOG_DIR/chief.log"
    ;;
  *)
    echo "Usage: $0 install | remove | status | logs"
    exit 1
    ;;
esac
