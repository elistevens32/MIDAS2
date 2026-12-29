# Claude's direct access to the server

Claude reaches the server through Claude Code's
[Remote Control](https://code.claude.com/docs/en/remote-control), which runs on
the server itself. The Mac is needed once, for the setup below. After that,
threads in the claude.ai project can work on the server while the Mac is off.

The server only makes outbound HTTPS connections. No port is opened, and SSH,
MIDAS and IB Gateway are not touched by the setup.

## Setup, from the Mac (about 5 minutes)

Steps 1 and 2 can be done by Claude through the Mac. Step 3 is Eli's.
`midas` is the SSH shortcut already on the Mac, which logs in as root.

1. Copy the files, from a checkout of this repository:

   ```bash
   scp -r deploy/claude-access midas:/root/
   ```

2. Install:

   ```bash
   ssh midas /root/claude-access/setup.sh install
   ```

3. Sign in, from a normal Terminal window:

   ```bash
   ssh -t midas /root/claude-access/setup.sh signin
   ```

   - Open the link it prints, approve, and paste the code back.
   - Answer `y` to each question.
   - When a claude.ai link appears, press Ctrl+C. The service takes over.
   - It should end with three `OK` lines and the date the sign-in ends.

4. Prove it without the Mac: quit Claude on the Mac, then ask in the project
   for a thread that works in `/srv/midas-ops` on the server and runs
   `systemctl status midas-app`. Allow the folder when the card appears.

## The sign-in ends on a fixed date

Using Claude does not extend it. When it ends, Claude loses access until
someone signs in again. **Run step 3 again shortly before a long trip**, then
compare the date it prints with the return date. To see the date at any time:

```bash
ssh midas /root/claude-access/setup.sh check
```

Trading does not depend on this sign-in. MIDAS and IB Gateway keep running.

## What Claude can and cannot do

Eli chose "MIDAS only" on 2026-12-29. Claude runs as its own user, `claude-ops`.

| Can | Cannot |
|---|---|
| Do anything the `midas` user can: deploy code, run scripts, read and edit `/opt/midas/.env` | Change system settings, SSH, the firewall or service files |
| Start, stop, restart, enable and disable `midas-app`, `ibgateway-paper` and `xvfb@1` | Control any other service |
| Read service logs | Become root |

- Reading `.env` includes the broker and email passwords in it.
- The trading code cannot read Claude's sign-in.
- Anyone who gets into Eli's Claude account can do what Claude can do here, so
  keep two-step verification on for the email account behind it.
- Claude and everything it runs share 1.6 GB of memory at most, and are stopped
  first if the server runs out, so that trading keeps running.

## When it does not work

| What you see | What to do |
|---|---|
| Claude says the server is offline | Wait 10 minutes. The service retries by itself after a network outage. |
| Still offline | Run `check` as above. |
| `not signed in` | Run step 3 again. |
| `Workspace not trusted` in the log | Run step 3 again and answer `y`. |

## Taking the access away

```bash
ssh midas /root/claude-access/setup.sh remove
```

Without a computer that can reach the server: "Log out of all devices" in
[claude.ai account settings](https://claude.ai/settings/account) ends the
sign-in.
