#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run this script with sudo: sudo bash scripts/installAdminDeploy.sh"
  exit 1
fi

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node || true)"

if [[ -z "$NODE_BIN" ]]; then
  echo "Node.js was not found in PATH."
  exit 1
fi

TARVIS_USER="$(stat -c '%U' "$REPO_DIR")"
if [[ -z "$TARVIS_USER" || "$TARVIS_USER" == "root" ]]; then
  echo "Could not determine a non-root Tarvis repository owner."
  exit 1
fi

cat > /etc/systemd/system/tarvis-deploy-pull.service <<EOF
[Unit]
Description=Tarvis owner Git pull
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$TARVIS_USER
WorkingDirectory=$REPO_DIR
ExecStart=$NODE_BIN $REPO_DIR/scripts/adminDeploy.js pull
PrivateTmp=true
EOF

cat > /etc/systemd/system/tarvis-deploy-hosting.service <<EOF
[Unit]
Description=Tarvis owner Firebase Hosting deploy
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$TARVIS_USER
WorkingDirectory=$REPO_DIR
ExecStart=$NODE_BIN $REPO_DIR/scripts/adminDeploy.js hosting
NoNewPrivileges=true
PrivateTmp=true
EOF

cat > /etc/systemd/system/tarvis-deploy-restart.service <<EOF
[Unit]
Description=Tarvis owner Berry restart

[Service]
Type=oneshot
User=$TARVIS_USER
WorkingDirectory=$REPO_DIR
ExecStart=$NODE_BIN $REPO_DIR/scripts/adminDeploy.js restart
NoNewPrivileges=true
PrivateTmp=true
EOF

cat > /etc/systemd/system/tarvis-deploy-all.service <<EOF
[Unit]
Description=Tarvis owner full deployment
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$TARVIS_USER
WorkingDirectory=$REPO_DIR
ExecStart=$NODE_BIN $REPO_DIR/scripts/adminDeploy.js all
NoNewPrivileges=true
PrivateTmp=true
EOF

cat > /etc/sudoers.d/tarvis-deploy <<EOF
$TARVIS_USER ALL=(root) NOPASSWD: /usr/bin/systemctl start tarvis-deploy-pull.service, /usr/bin/systemctl start tarvis-deploy-hosting.service, /usr/bin/systemctl start tarvis-deploy-restart.service, /usr/bin/systemctl start tarvis-deploy-all.service, /usr/bin/systemctl restart tarvis --no-block
EOF

chmod 0440 /etc/sudoers.d/tarvis-deploy
visudo -cf /etc/sudoers.d/tarvis-deploy

systemctl daemon-reload

echo "Tarvis deployment controls installed."
echo "Repository: $REPO_DIR"
echo "User:       $TARVIS_USER"
echo "Node:       $NODE_BIN"
echo
echo "Allowed deployment services:"
systemctl cat tarvis-deploy-pull.service >/dev/null
systemctl cat tarvis-deploy-hosting.service >/dev/null
systemctl cat tarvis-deploy-restart.service >/dev/null
systemctl cat tarvis-deploy-all.service >/dev/null
echo "OK"
