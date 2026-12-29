# MIDAS server

You are running on Eli's Hetzner server, the machine that trades. This is not
a development copy. Write and test code in the MIDAS2 repository first, then
deploy it here.

## Where things are

- MIDAS: `/opt/midas`, owned by `midas`. Settings: `/opt/midas/.env`.
- Services: `midas-app`, `ibgateway-paper` (API port 4002), `xvfb@1`.
- You are the user `claude-ops`. This folder is only your workspace.

## How to do things

- Anything in MIDAS: `sudo -u midas -H bash -c 'cd /opt/midas && <command>'`
- Services: `sudo systemctl start|stop|restart|enable|disable <service>`, using
  the exact names above, one service per command, without `.service`.
- Status and logs need no sudo: `systemctl status midas-app`,
  `journalctl -u ibgateway-paper -n 100`.
- Other root work is not allowed from here. Tell Eli what is needed.

## Rules

- Paper trading only. Never enable the live account or a live port.
- Every start of `ibgateway-paper` is a new IBKR login, and repeated failed
  logins lock the account. Before starting or restarting it, run
  `sudo -u midas -H /opt/midas/deploy/gateway-login-guard.sh status`. Never
  retry in a loop, start the Gateway around the guard, or run the guard's
  `clear` without Eli's word.
- Do not restart `midas-app` or `ibgateway-paper` during US market hours
  (9:30 to 16:00 New York time) unless something is broken or Eli asks.
- Never print `.env`, passwords or account numbers. Check that a setting
  exists with `grep -c '^NAME=' /opt/midas/.env`.
- Back up a file or database before you replace it.
- Memory is capped at 1.6 GB for all sessions together. Run the full test
  suite in the cloud, not here.
