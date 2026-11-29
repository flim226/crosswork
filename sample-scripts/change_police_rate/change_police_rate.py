#!/usr/bin/env python3
"""Randomize the police rate in Cisco IOS XR policy-map POLICE-IN.

Requires Netmiko. Set RTR_HOST, RTR_USERNAME, and RTR_PASSWORD in the
environment before running. Changes are committed on IOS XR and then verified.
"""

from __future__ import annotations

import argparse
import logging
import os
import random
import re
import signal
import sys
import time
from typing import Optional

try:
    from netmiko import ConnectHandler
except ImportError:
    print("Missing dependency: install Netmiko with `python -m pip install netmiko`", file=sys.stderr)
    raise SystemExit(2)


POLICY_NAME = "POLICE-IN"
MIN_KBPS = 500
MAX_KBPS = 2000
STOP = False


def request_stop(_signum: int, _frame: object) -> None:
    global STOP
    STOP = True


def find_police_command(policy_config: str) -> tuple[str, str]:
    """Return (class name, police line), requiring exactly one police line."""
    current_class: Optional[str] = None
    matches: list[tuple[str, str]] = []
    in_policy = False
    policy_indent = 0

    for raw_line in policy_config.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        indent = len(raw_line) - len(raw_line.lstrip())
        if re.fullmatch(rf"policy-map\s+{re.escape(POLICY_NAME)}", line, re.I):
            in_policy = True
            policy_indent = indent
            current_class = None
            continue
        if not in_policy:
            continue
        # IOS/IOS XE commonly terminates a block with '!'; IOS XR commonly
        # uses indentation. Handle either format when reading a full config.
        if line == "!" or (indent <= policy_indent and not line.startswith("policy-map ")):
            break
        if re.match(r"^class\s+", line, re.I):
            current_class = line.split(None, 1)[1].strip()
            continue
        if re.match(r"^police\s+", line, re.I):
            if current_class is None:
                raise ValueError("Found a police command outside a class in POLICE-IN")
            matches.append((current_class, line))

    if len(matches) != 1:
        raise ValueError(
            f"Expected exactly one police command in policy-map {POLICY_NAME}; found {len(matches)}"
        )
    return matches[0]


def replace_rate(police_line: str, new_kbps: int) -> str:
    """Update a supported IOS/IOS XE police rate while preserving other args."""
    new_bps = new_kbps * 1000

    # IOS/IOS XE: police cir <bps> ...
    match = re.match(r"^(police\s+cir\s+)(\d+)(?=\s|$)(.*)$", police_line)
    if match:
        return f"{match.group(1)}{new_bps}{match.group(3)}"

    # IOS/IOS XE: police <bps> <committed-burst> <excess-burst> ...
    match = re.match(r"^(police\s+)(\d+)(\s+\d+\s+\d+.*)$", police_line)
    if match:
        return f"{match.group(1)}{new_bps}{match.group(3)}"

    # IOS/IOS XE variants that include explicit bps or kbps units.
    match = re.match(r"^(police\s+rate\s+)(\d+)(\s+(?:bps|bit/s)\b.*)$", police_line, re.I)
    if match:
        return f"{match.group(1)}{new_bps}{match.group(3)}"
    match = re.match(r"^(police\s+rate\s+)(\d+)(\s+(?:kbps|kbit/s)\b.*)$", police_line, re.I)
    if match:
        return f"{match.group(1)}{new_kbps}{match.group(3)}"

    raise ValueError(f"Unsupported police command syntax: {police_line}")


def read_policy_police(connection: object) -> tuple[str, str]:
    """Read POLICE-IN, falling back to the full config when section filters fail."""
    filtered_config = connection.send_command(
        f"show running-config | section ^policy-map {POLICY_NAME}",
        read_timeout=20,
    )
    try:
        return find_police_command(filtered_config)
    except ValueError as filtered_error:
        full_config = connection.send_command("show running-config", read_timeout=60)
        try:
            return find_police_command(full_config)
        except ValueError as full_error:
            excerpt = " | ".join(
                line.strip() for line in filtered_config.splitlines() if line.strip()
            )[:500]
            raise ValueError(
                f"Could not locate a police command in {POLICY_NAME}. "
                f"Filtered config excerpt: {excerpt or '<empty>'}. "
                f"Filtered parse: {filtered_error}; full-config parse: {full_error}"
            ) from full_error


def apply_one_change(host: str, username: str, password: str, device_type: str) -> None:
    device = {
        "device_type": device_type,
        "host": host,
        "username": username,
        "password": password,
        "fast_cli": False,
        "conn_timeout": 15,
        "auth_timeout": 15,
        "banner_timeout": 15,
    }
    connection = ConnectHandler(**device)
    try:
        class_name, old_line = read_policy_police(connection)
        rate_kbps = random.randint(MIN_KBPS, MAX_KBPS)
        new_line = replace_rate(old_line, rate_kbps)

        config_commands = [f"policy-map {POLICY_NAME}", f"class {class_name}", new_line]
        result = connection.send_config_set(
            config_commands,
            read_timeout=30,
            error_pattern=r"(?i)(%.*(?:invalid|incomplete|ambiguous|error|failed)|commit failed)",
        )
        commit_result = ""
        if device_type == "cisco_xr":
            # Use Netmiko's IOS XR commit handler so commit prompts and failures
            # are handled correctly. IOS XR send_config_set leaves config mode open.
            commit_result = connection.commit(read_timeout=120)
            connection.exit_config_mode()

        updated_class, updated_line = read_policy_police(connection)
        if updated_class != class_name or updated_line != new_line:
            raise RuntimeError("Device did not report the requested police command after configuration")
        logging.info(
            "Applied %d kbps under policy-map %s, class %s (previous command: %s)",
            rate_kbps,
            POLICY_NAME,
            class_name,
            old_line,
        )
        logging.debug("Device response: %s %s", result.strip(), commit_result.strip())
    finally:
        connection.disconnect()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--interval", type=float, default=600, help="seconds between changes (default: 600)")
    parser.add_argument("--log-file", default="police_rate.log", help="log file path")
    parser.add_argument("--device-type", default=os.getenv("RTR_DEVICE_TYPE", "cisco_xr"),
                        help="Netmiko device type (default: cisco_xr or RTR_DEVICE_TYPE)")
    parser.add_argument("--once", action="store_true", help="make one change and exit")
    args = parser.parse_args()

    if args.interval <= 0:
        parser.error("--interval must be greater than zero")

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        handlers=[logging.FileHandler(args.log_file), logging.StreamHandler()],
    )

    host = os.getenv("RTR_HOST")
    username = os.getenv("RTR_USERNAME")
    password = os.getenv("RTR_PASSWORD")
    missing = [name for name, value in (
        ("RTR_HOST", host), ("RTR_USERNAME", username), ("RTR_PASSWORD", password)
    ) if not value]
    if missing:
        logging.error("Missing required environment variable(s): %s", ", ".join(missing))
        return 2

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)
    logging.info("Starting rate changes for %s on %s; interval=%ss", POLICY_NAME, host, args.interval)

    while not STOP:
        try:
            apply_one_change(host, username, password, args.device_type)
        except Exception:
            logging.exception("Rate change failed")
        if args.once or STOP:
            break
        # Sleep in short increments so SIGINT/SIGTERM stops promptly.
        remaining = args.interval
        while remaining > 0 and not STOP:
            delay = min(remaining, 1.0)
            time.sleep(delay)
            remaining -= delay

    logging.info("Stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
