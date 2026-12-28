# change_police_rate.py

Periodically sets the police rate in the Cisco IOS XR policy-map `POLICE-IN` to a random value between 500 and 2000 kbps, using **Netmiko** over SSH.

## Overview

Testing traffic-engineering, telemetry, or assurance workflows often needs a link whose usable bandwidth changes over time. This script produces that by reconfiguring a policer on a router at a fixed interval. Each run connects to the router, finds the single `police` command under `policy-map POLICE-IN`, replaces its rate with a new random value, commits the change, and reads the configuration back to confirm the router applied it.

The script runs continuously until stopped (`Ctrl-C` or `SIGTERM`), or makes one change and exits with `--once`. Every change is logged to the console and to a log file.

## Requirements

- Python 3.9 or later
- [Netmiko](https://github.com/ktbyers/netmiko) (`python -m pip install netmiko`)
- SSH access to the router with a user that is allowed to change and commit configuration
- A policy-map named `POLICE-IN` on the router containing **exactly one** `police` command, inside a class

Example router configuration (IOS XR):

```
class-map match-any POLICE-IN-CLASS
 match any
 end-class-map
!
policy-map POLICE-IN
 class POLICE-IN-CLASS
  police rate 1000 kbps
  !
 !
 class class-default
 !
 end-policy-map
!
interface GigabitEthernet0/0/0/0
 service-policy input POLICE-IN
!
```

## Usage

Credentials and the target router are read from environment variables, so they never appear on the command line:

| Variable | Required | Description |
| --- | --- | --- |
| `RTR_HOST` | Yes | Router IP address or hostname |
| `RTR_USERNAME` | Yes | SSH username |
| `RTR_PASSWORD` | Yes | SSH password |
| `RTR_DEVICE_TYPE` | No | Netmiko device type. Default `cisco_xr`. Overridden by `--device-type`. |

```bash
export RTR_HOST=192.0.2.1
export RTR_USERNAME=admin
read -rs RTR_PASSWORD && export RTR_PASSWORD

python3 change_police_rate.py [options]
```

Common examples:

```bash
# Change the rate every 10 minutes (default) until Ctrl-C
python3 change_police_rate.py

# Change the rate every 60 seconds, logging to a custom file
python3 change_police_rate.py --interval 60 --log-file lab-pe1.log

# Make a single change and exit
python3 change_police_rate.py --once

# Run in the background and stop it later
nohup python3 change_police_rate.py --interval 300 >/dev/null 2>&1 &
kill %1        # SIGTERM; the script stops at the next opportunity
```

### Self-contained zip

`change_police_rate.zip` bundles the script with Netmiko and all of its dependencies for **Linux x86_64** (glibc 2.17 or later, CPython 3.9.2–3.14), so no `pip install` is needed on the target host:

```bash
python3 change_police_rate.zip --once
# or: chmod +x change_police_rate.zip && ./change_police_rate.zip --once
```

Python cannot load compiled modules (cryptography, bcrypt, PyNaCl, cffi) from inside a zip, so on first run the bundled libraries are extracted to `~/.cache/change_police_rate/<build-id>/` (override with `CPR_CACHE_DIR`). Later runs reuse that directory. The bundled versions are listed in `requirements.lock` inside the zip.

To rebuild it (from any OS with Python 3.9+ and internet access):

```bash
./build_zip.sh
# Other targets, for example Linux aarch64:
PLATFORMS="manylinux2014_aarch64 manylinux_2_28_aarch64" ./build_zip.sh
```

### Options

| Option | Default | Description |
| --- | --- | --- |
| `--interval SECONDS` | `600` | Seconds to wait between changes. Must be greater than zero. Fractions are allowed. |
| `--log-file PATH` | `police_rate.log` | File the log is appended to. The same lines are also written to standard error. |
| `--device-type TYPE` | `cisco_xr` or `RTR_DEVICE_TYPE` | Netmiko device type. Only `cisco_xr` commits the change; see [Notes](#notes). |
| `--once` | | Make one change and exit instead of looping. |

## Sample output

```text
2026-11-29 21:46:00,104 INFO Starting rate changes for POLICE-IN on 192.0.2.1; interval=600.0s
2026-11-29 21:46:09,872 INFO Applied 1342 kbps under policy-map POLICE-IN, class POLICE-IN-CLASS (previous command: police rate 1000 kbps)
2026-11-29 21:56:18,531 INFO Applied 617 kbps under policy-map POLICE-IN, class POLICE-IN-CLASS (previous command: police rate 1342 kbps)
2026-11-29 21:58:02,007 INFO Stopped
```

When a change fails, the error and its traceback are logged and the script tries again at the next interval:

```text
2026-11-29 22:06:12,440 ERROR Rate change failed
Traceback (most recent call last):
  ...
ValueError: Could not locate a police command in POLICE-IN. Filtered config excerpt: ... Filtered parse: Expected exactly one police command in policy-map POLICE-IN; found 0; full-config parse: ...
```

## How it works

1. **Connect** — Opens an SSH session with Netmiko (15-second connect, authentication, and banner timeouts). A new session is opened for every change and closed afterwards.
2. **Read the policy** — Runs `show running-config | section ^policy-map POLICE-IN`. If that output cannot be parsed (for example, the platform does not support `| section`), it falls back to the full `show running-config`.
3. **Find the police command** — Parses the `POLICE-IN` block and records the class name and the `police` line. The block ends at a `!` line or at the next line indented at or above the `policy-map` line. Anything other than exactly one `police` command inside a class is an error.
4. **Pick a rate** — Chooses a random whole number of kbps from 500 to 2000, inclusive.
5. **Rewrite the line** — Replaces only the rate, keeping every other argument on the line (burst sizes, actions, and so on). See [Supported police syntax](#supported-police-syntax).
6. **Configure and commit** — Sends `policy-map POLICE-IN`, `class <class>`, and the new `police` line. Output matching `% ... invalid|incomplete|ambiguous|error|failed` or `commit failed` is treated as a failure. On IOS XR the change is then committed with Netmiko's commit handler (120-second timeout) and configuration mode is exited.
7. **Verify** — Reads the policy again and checks that the class name and `police` line exactly match what was sent. A mismatch is logged as a failed change.
8. **Wait** — Sleeps for `--interval` seconds in 1-second steps, so `Ctrl-C` or `SIGTERM` stops the script within about a second.

## Supported police syntax

| Existing command | Rate written as |
| --- | --- |
| `police rate <n> kbps` / `kbit/s` ... | kbps |
| `police rate <n> bps` / `bit/s` ... | bps (`kbps × 1000`) |
| `police cir <n>` ... | bps (`kbps × 1000`) |
| `police <n> <bc> <be>` ... | bps (`kbps × 1000`) |

Any other form, such as `police rate <n> mbps`, `police rate percent <n>`, or `police rate <n>` with no unit, is rejected with `Unsupported police command syntax`, and the router is not changed. Change the existing command to `police rate <n> kbps` before running the script.

## Notes

- The policy-map name (`POLICE-IN`) and rate range (500–2000 kbps) are constants at the top of the script. Edit `POLICY_NAME`, `MIN_KBPS`, and `MAX_KBPS` to change them.
- **IOS XR only commits.** With any other `--device-type` (for example `cisco_ios` or `cisco_xe`), the change is applied to the running configuration but not saved to the startup configuration.
- Every interface that uses `POLICE-IN` gets the new rate. Use a policy-map that is attached only where you want the rate to change.
- A failed change does not stop the loop; the script logs it and tries again after the next interval. With `--once`, the exit code is 0 even if the change failed, so check the log.
- Exit code 2 means a required environment variable is missing, Netmiko is not installed, or an option is invalid.
- Each change opens a new SSH session. Keep `--interval` well above the time one change takes, and within any SSH session-rate limits on the router.
- The password is read only from `RTR_PASSWORD` and is never logged. Use `read -rs` or a secrets manager to set it, rather than putting it in your shell history.
