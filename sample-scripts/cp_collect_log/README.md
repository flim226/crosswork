# Application Note: Downloading Collector Logs from Crosswork Planning

## Overview

This application note describes how to use the `cp_collect_log.py` script to download collector logs, collector databases, and record-mode files from a **Cisco Crosswork Planning** collection (a collector network such as `sr_topo_igp`). Use it to gather troubleshooting data for every collector in a collection in a single run, instead of downloading each file from the UI.

## Requirements

- Platform: Cisco Crosswork Planning 7.2 or later
- Python 3.6 or later

### Python Packages

| Package | Purpose |
|---------|---------|
| `requests` | HTTP client for the SSO and collector REST API calls |
| `urllib3` | HTTP transport used by `requests`; imported directly only to suppress `InsecureRequestWarning` when `-k` / `--insecure` is used |
| `argparse` | Command-line argument parsing |
| `getpass` | Password prompt without echo |
| `os`, `re` | File paths, safe file names, and environment variables |

### Installation

```bash
pip install requests urllib3
```

## Script Purpose

`cp_collect_log.py` has three modes:

1. **List collections** (`--list-collections`): prints the collections on the controller
2. **List collectors** (`-c <COLLECTION> --list-collectors`): prints the collectors in a collection that match the collector filters
3. **Download** (`-c <COLLECTION>`): downloads the selected files for each matching collector

For each collector, the script can download:

| Kind | File gateway endpoint | Saved as |
|------|-----------------------|----------|
| `logs` | `.../collectors/{cid}/logs` | `<collector>-logs.tar` |
| `db` | `.../collectors/{cid}/db` | `<collector>-collector.db` |
| `record` | `.../collectors/{cid}/record-file` | `<collector>-records.tar` |

A collector that has not run, or has no record-mode output, returns HTTP 404. The script reports this as `not available`; it is not treated as a failure.

## Script Architecture

```
┌───────────────────┐  1. JWT from file or SSO      ┌────────────────────────────────────┐
│ cp_collect_log.py │──────────────────────────────▶│ /crosswork/sso/v1/tickets          │
│                   │                               │ /crosswork/sso/v2/tickets/jwt      │
│                   │                               └────────────────────────────────────┘
│                   │  2. GET collections           ┌────────────────────────────────────┐
│                   │──────────────────────────────▶│ /cp/apiGateway/collector/v1/       │
│                   │  3. GET collectors            │   networks[/{id}/collectors]       │
│                   │                               └────────────────────────────────────┘
│                   │  4. GET logs, db, record-file ┌────────────────────────────────────┐
│                   │──────────────────────────────▶│ /cp/apiGateway/collector/v1/       │
│                   │                               │   file-gateway/networks/{id}/      │
│                   │                               │   collectors/{cid}/<kind>          │
└───────────────────┘                               └────────────────────────────────────┘
         │
         ▼
<output-dir>/<collection>/<collector>/<collector>-<file>
```

All endpoints are relative to `https://<CW_IP>:30603`. Downloads are streamed to `<file>.part` and renamed when the transfer completes, so an interrupted download never leaves a truncated file under the final name.

## Command Line Interface

### Usage

```bash
python cp_collect_log.py --ip <CW_IP> --list-collections [auth options]
python cp_collect_log.py --ip <CW_IP> -c <COLLECTION> --list-collectors [filters] [auth options]
python cp_collect_log.py --ip <CW_IP> -c <COLLECTION> [filters] [--download KIND ...] [-o DIR] [-f] [auth options]
```

### Arguments

| Argument | Short | Required | Description |
|----------|-------|----------|-------------|
| `--ip` | | Yes | Crosswork IP address or hostname |
| `--port` | | No | HTTPS port (default `30603`) |
| `--collection` | `-c` | Unless `--list-collections` | Collection name, for example `sr_topo_igp`, or its numeric ID |
| `--list-collections` | | No | List collections and exit |
| `--list-collectors` | | No | List the collectors in `--collection` that match the filters, and exit |
| `--collector` | | No | Only this collector name. Repeatable. |
| `--collector-type` | | No | Only this collector type, for example `TOPO_IGP` (case-insensitive). Repeatable. |
| `--collector-id` | | No | Only this collector ID. Repeatable. |
| `--download` | | No | One or more of `logs`, `db`, `record`, `all` (default `all`) |
| `--output-dir` | `-o` | No | Output directory (default `.`) |
| `--force` | `-f` | No | Overwrite files that already exist. Without it, existing files are skipped without contacting the server. |
| `--jwt` | | No | JWT file to use (default when no credentials are given: `~/.crosswork/<CW_IP>.jwt`) |
| `--username` | `-u` | No | Username. Falls back to `CW_USERNAME`, then a prompt. |
| `--password` | `-p` | No | Password. Falls back to `CW_PASSWORD`, then a hidden prompt. |
| `--timeout` | | No | HTTP timeout in seconds per request (default `120`) |
| `--cacert` | | No | CA bundle used to verify the server certificate |
| `--insecure` | `-k` | No | Disable SSL certificate verification. Prints a warning to stderr. Cannot be combined with `--cacert`. |

Collector filters of different kinds are combined with AND; repeating one filter combines its values with OR. For example, `--collector-type TOPO_IGP --collector-type TOPO_BGPLS_XTC --collector-id 7` selects collector 7 only if its type is one of the two.

### Credential Resolution

1. `--jwt FILE`, if given
2. `~/.crosswork/<CW_IP>.jwt`, if it exists and neither `-u` nor `-p` is given (create it with [`cw_get_jwt.py`](../cw_get_jwt/README.md))
3. Username and password from the command line, then `CW_USERNAME` / `CW_PASSWORD`, then an interactive prompt

Prefer a saved JWT, the prompt, or environment variables over `-p`, because `-p` values are visible in the process list and shell history.

### Example Usage

```bash
# Save a JWT once, then reuse it
python ../cw_get_jwt/cw_get_jwt.py --ip 198.18.134.229 -u admin -k

# List collections and the collectors in one of them
python cp_collect_log.py --ip 198.18.134.229 -k --list-collections
python cp_collect_log.py --ip 198.18.134.229 -k -c sr_topo_igp --list-collectors

# Download everything for every collector in sr_topo_igp
python cp_collect_log.py --ip 198.18.134.229 -k -c sr_topo_igp

# Only logs and databases of the IGP collector, into ./out, replacing old files
python cp_collect_log.py --ip 198.18.134.229 -k -c sr_topo_igp \
    --collector-type TOPO_IGP --download logs db -o ./out -f

# Use a CA bundle instead of -k
python cp_collect_log.py --ip cp.example.com --cacert ./cp-ca.pem -c sr_topo_igp
```

### Sample Output

Values are illustrative.

```
WARNING: SSL verification disabled
Using JWT from /Users/<you>/.crosswork/198.18.134.229.jwt
Collection sr_topo_igp (id 3): 2 collector(s), downloading logs, db, record

[7] IGP-sr_topo_igp (TOPO_IGP)
  logs        482,304 bytes -> ./sr_topo_igp/IGP-sr_topo_igp/IGP-sr_topo_igp-logs.tar
  db        1,048,576 bytes -> ./sr_topo_igp/IGP-sr_topo_igp/IGP-sr_topo_igp-collector.db
  record  not available (HTTP 404)

[8] BGPLS-sr_topo_igp (TOPO_BGPLS_XTC)
  logs        120,832 bytes -> ./sr_topo_igp/BGPLS-sr_topo_igp/BGPLS-sr_topo_igp-logs.tar
  db      FAILED: HTTP 500: <response body>
  record  not available (HTTP 404)

Done: 3 file(s) downloaded to ./sr_topo_igp, 2 not available, 1 failed.
```

Collection and collector names are reduced to `A-Z a-z 0-9 . _ -` when used as directory and file names; other characters become `_`.

## Exit Status

| Status | Meaning |
|--------|---------|
| `0` | Listing succeeded, or every requested file was downloaded, skipped, or not available |
| `1` | Any download failed, nothing at all was available, or a fatal error occurred |
| `2` | Invalid arguments (`argparse` usage error) |

## Error Handling

Fatal errors are printed to stderr as `Error: <message>`. A failure on one file is printed as `FAILED` and the script continues with the remaining files.

| Error | Scenario | Message |
|-------|----------|---------|
| Authentication | Invalid credentials | `get_ticket returned HTTP 401 ...` |
| Expired or invalid JWT | Collector API returns 401 or 403 | `... JWT missing, invalid, or expired; refresh it with cw_get_jwt.py or pass --username` |
| JWT file | `--jwt` file missing or empty | `JWT file not found: <path>` or `JWT file is empty: <path>` |
| Unknown collection | Name or ID not found | `Collection '<name>' not found. Available collections: ...` |
| No match | Filters select no collector | `No collector in '<name>' matches the selection; use --list-collectors to see them` |
| Download failure | Non-404 HTTP error or broken transfer | `<kind> FAILED: HTTP <code>: <body>` (continues) |
| Network | Unreachable host, timeout, TLS failure | The underlying `requests` error |

## Security Considerations

- SSL certificate verification is **enabled by default**. Use `--cacert` to trust a private CA; use `-k` only in labs.
- No credentials are stored in the script. Tokens and passwords are never printed.
- The JWT is a bearer credential. Keep `~/.crosswork` at mode `0700` and token files at `0600` (as `cw_get_jwt.py` creates them).
- Downloaded logs and databases can contain device names, addresses, and configuration details. Store and share them according to your data-handling policy.

## Troubleshooting

| Issue | Cause | Solution |
|-------|-------|----------|
| `CERTIFICATE_VERIFY_FAILED` | Self-signed or untrusted certificate | Use `--cacert`, or `-k` in a lab |
| `JWT missing, invalid, or expired` | Saved token expired | Rerun `cw_get_jwt.py`, or pass `-u` |
| Every file is `not available` | Collectors have not run yet, or record mode is off | Run the collection in Crosswork Planning, then retry |
| `record` is `not available` after enabling record mode | The recording is written by the next collection run | Wait for the next scheduled run, or run the collection now, then retry with `--download record` |
| `exists, skipped` | File from an earlier run | Add `-f`, or use a different `-o` |
| Timeout on large databases | Slow link or large file | Increase `--timeout` |

## References

- [Cisco Crosswork Network Controller Documentation](https://www.cisco.com/c/en/us/support/cloud-systems-management/crosswork-network-controller/series.html)
- [Crosswork API Documentation](https://developer.cisco.com/docs/crosswork/)
- [`cw_get_jwt.py`](../cw_get_jwt/README.md)

---

*Document Version: 1.0*  
*Script: cp_collect_log.py*  
*Platform: Cisco Crosswork Planning 7.2 or later*
