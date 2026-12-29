#!/usr/bin/env python3
"""Download collector logs, databases, and record files from a Crosswork Planning collection. """

import argparse
import getpass
import os
import re
import sys
from typing import List, Optional, Union

import requests
import urllib3

DEFAULT_PORT = 30603
DEFAULT_TIMEOUT = 120
CHUNK_SIZE = 65536

# Environment variable names for credential lookup
ENV_USERNAME = "CW_USERNAME"
ENV_PASSWORD = "CW_PASSWORD"

# Download kind -> (file gateway URL suffix, local file name suffix)
DOWNLOADS = {
    "logs": ("logs", "logs.tar"),
    "db": ("db", "collector.db"),
    "record": ("record-file", "records.tar"),
}


class CollectorLogError(RuntimeError):
    """Raised when authentication, a lookup, or an API call fails."""


class DownloadError(CollectorLogError):
    """Raised when one download fails; the remaining downloads continue."""


class _TimeoutAdapter(requests.adapters.HTTPAdapter):
    """HTTPAdapter that applies a default timeout to every request."""

    def __init__(self, timeout: int):
        self._timeout = timeout
        super().__init__()

    def send(self, *args, **kwargs):
        if kwargs.get("timeout") is None:
            kwargs["timeout"] = self._timeout
        return super().send(*args, **kwargs)


def _create_session(*, verify_ssl: Union[bool, str], timeout: int) -> requests.Session:
    """Create an HTTP session with a default timeout and TLS verification.

    ``verify_ssl`` is True, False, or the path to a CA bundle.
    """
    if verify_ssl is False:
        urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)
    session = requests.Session()
    session.verify = verify_ssl
    adapter = _TimeoutAdapter(timeout)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def _safe_name(name: str) -> str:
    """Return ``name`` reduced to characters that are safe in a file name."""
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("_") or "unnamed"


def check_response(resp: requests.Response, context: str) -> None:
    """Raise CollectorLogError with useful context when an HTTP response fails."""
    if resp.ok:
        return
    body = (resp.text or "").strip()
    if len(body) > 500:
        body = body[:500] + "..."
    if not body:
        body = "<empty response body>"
    reason = getattr(resp, "reason", "")
    status = f"HTTP {resp.status_code}"
    if reason:
        status = f"{status} {reason}"
    raise CollectorLogError(f"{context} returned {status}: {body}")


def get_ticket(session: requests.Session, base_url: str, username: str, password: str) -> str:
    """POST credentials to Crosswork SSO and return a ticket-granting ticket."""
    url = f"{base_url}/crosswork/sso/v1/tickets"
    resp = session.post(
        url,
        data={"username": username, "password": password},
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    check_response(resp, "get_ticket")

    location = resp.headers.get("Location", "")
    if location:
        ticket = location.rstrip("/").split("/")[-1]
    else:
        try:
            ticket = resp.json().get("ticket", "")
        except ValueError:
            ticket = resp.text.strip()

    if not ticket:
        raise CollectorLogError(f"Could not extract ticket from response: {resp.text[:300]}")
    return ticket


def get_token(session: requests.Session, base_url: str, ticket: str) -> str:
    """Exchange a Crosswork SSO ticket for a JWT bearer token via SSO v2."""
    url = f"{base_url}/crosswork/sso/v2/tickets/jwt"
    resp = session.post(
        url,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        data={"tgt": ticket, "service": f"{base_url}/app-dashboard"},
    )
    check_response(resp, "get_token")

    try:
        token = resp.json().get("token", "")
    except ValueError:
        token = resp.text.strip()

    if not token:
        raise CollectorLogError(f"Could not extract token from response: {resp.text[:300]}")
    return token


def get_jwt(
    ip: str,
    username: str,
    password: str,
    *,
    port: int = DEFAULT_PORT,
    verify_ssl: Union[bool, str] = True,
    timeout: int = DEFAULT_TIMEOUT,
) -> str:
    """Authenticate to Crosswork and return the JWT token string."""
    session = _create_session(verify_ssl=verify_ssl, timeout=timeout)
    base_url = f"https://{ip}:{port}"
    ticket = get_ticket(session, base_url, username, password)
    return get_token(session, base_url, ticket)


def _api_get(
    session: requests.Session,
    url: str,
    token: str,
    context: str,
    *,
    accept: str = "application/json",
    **kwargs,
) -> requests.Response:
    """GET ``url`` with the bearer token, turning 401/403 into an actionable error."""
    headers = {"Authorization": f"Bearer {token}", "Accept": accept}
    resp = session.get(url, headers=headers, **kwargs)
    if resp.status_code in (401, 403):
        resp.close()
        raise CollectorLogError(
            f"{context} returned HTTP {resp.status_code}: JWT missing, invalid, or expired; "
            "refresh it with cw_get_jwt.py or pass --username"
        )
    return resp


def _json_data(resp: requests.Response, context: str) -> List[dict]:
    """Return the ``data`` list from a collector API response."""
    check_response(resp, context)
    try:
        return resp.json().get("data") or []
    except (ValueError, AttributeError) as e:
        raise CollectorLogError(f"{context} returned an unexpected response: {e}") from e


def list_networks(session: requests.Session, gw: str, token: str) -> List[dict]:
    """Return the collections (collector networks) on the controller."""
    url = f"{gw}/collector/v1/networks"
    return _json_data(_api_get(session, url, token, "list_networks"), "list_networks")


def find_network(networks: List[dict], name: str) -> dict:
    """Return the collection whose name, or failing that numeric ID, is ``name``."""
    for network in networks:
        if network.get("name") == name:
            return network
    for network in networks:
        if str(network.get("id")) == name:
            return network
    avail = ", ".join(sorted(str(n.get("name", "?")) for n in networks)) or "<none>"
    raise CollectorLogError(f"Collection '{name}' not found. Available collections: {avail}")


def list_collectors(session: requests.Session, gw: str, token: str, network_id: int) -> List[dict]:
    """Return the collectors configured in one collection."""
    url = f"{gw}/collector/v1/networks/{network_id}/collectors"
    return _json_data(_api_get(session, url, token, "list_collectors"), "list_collectors")


def select_collectors(
    collectors: List[dict],
    names: Optional[List[str]],
    types: Optional[List[str]],
    ids: Optional[List[int]],
) -> List[dict]:
    """Return the collectors that match every filter that is set."""
    selected = []
    for collector in collectors:
        if names and collector.get("name") not in names:
            continue
        if types and (collector.get("type") or "").upper() not in types:
            continue
        if ids and collector.get("id") not in ids:
            continue
        selected.append(collector)
    return selected


def download_artifact(
    session: requests.Session,
    url: str,
    token: str,
    collector_type: str,
    path: str,
) -> Optional[int]:
    """Stream one file gateway artifact to ``path``.

    Returns the number of bytes written, or None when the collector has nothing
    to download (HTTP 404). The file is written to ``<path>.part`` and renamed
    only after the transfer completes.
    """
    resp = _api_get(session, url, token, "download", accept="*/*", stream=True,
                    params={"collectorType": collector_type})
    try:
        if resp.status_code == 404:
            return None
        if not resp.ok:
            body = (resp.text or "").strip()[:300] or "<empty response body>"
            raise DownloadError(f"HTTP {resp.status_code}: {body}")

        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        tmp = path + ".part"
        size = 0
        try:
            with open(tmp, "wb") as fh:
                for chunk in resp.iter_content(chunk_size=CHUNK_SIZE):
                    fh.write(chunk)
                    size += len(chunk)
            os.replace(tmp, path)
        except BaseException:
            if os.path.exists(tmp):
                os.remove(tmp)
            raise
        return size
    finally:
        resp.close()


def print_collections(networks: List[dict]) -> None:
    """Print a table of collections."""
    if not networks:
        print("No collections found.")
        return
    print(f"{'ID':>4}  {'NAME':<30} {'NODE PROFILE':<20} DRAFT")
    for n in sorted(networks, key=lambda n: n.get("id") or 0):
        print(f"{n.get('id', '')!s:>4}  {n.get('name') or '':<30} "
              f"{n.get('nodeProfile') or '':<20} {'yes' if n.get('draft') else 'no'}")


def print_collectors(network: dict, collectors: List[dict]) -> None:
    """Print a table of collectors in one collection."""
    print(f"Collection {network.get('name')} (id {network.get('id')}):")
    if not collectors:
        print("  No collectors match the selection.")
        return
    print(f"{'ID':>4}  {'TYPE':<22} NAME")
    for c in collectors:
        print(f"{c.get('id', '')!s:>4}  {c.get('type') or '':<22} {c.get('name') or ''}")


def _resolve_credentials(args) -> tuple:
    """Resolve username and password from args, environment, or interactive prompt.

    Priority: CLI arg > environment variable > interactive prompt.
    """
    username = args.username or os.environ.get(ENV_USERNAME)
    if not username:
        username = input("Username: ")

    password = args.password or os.environ.get(ENV_PASSWORD)
    if not password:
        password = getpass.getpass("Password: ")

    return username, password


def _read_jwt_file(jwt_path: str) -> str:
    """Return the token stored in ``jwt_path``."""
    if not os.path.isfile(jwt_path):
        raise CollectorLogError(f"JWT file not found: {jwt_path}")
    with open(jwt_path, encoding="utf-8") as fh:
        token = fh.read().strip()
    if not token:
        raise CollectorLogError(f"JWT file is empty: {jwt_path}")
    print(f"Using JWT from {jwt_path}")
    return token


def _token_from_args(args, verify_ssl: Union[bool, str]) -> str:
    """Return a JWT from --jwt, the cached ~/.crosswork/<ip>.jwt, or credentials.

    The cached file is used only when neither --username nor --password is given.
    """
    if args.jwt:
        return _read_jwt_file(os.path.expanduser(args.jwt))
    if args.username is None and args.password is None:
        default_jwt = os.path.join(os.path.expanduser("~/.crosswork"), f"{args.ip}.jwt")
        if os.path.isfile(default_jwt):
            return _read_jwt_file(default_jwt)
    username, password = _resolve_credentials(args)
    print(f"Authenticating to {args.ip}...")
    return get_jwt(args.ip, username, password, port=args.port, verify_ssl=verify_ssl,
                   timeout=args.timeout)


def _download_collection(session: requests.Session, gw: str, token: str, network: dict,
                         collectors: List[dict], args) -> int:
    """Download the requested artifacts for each collector and return the exit code."""
    kinds = list(DOWNLOADS) if "all" in args.download else list(dict.fromkeys(args.download))
    base_dir = os.path.join(args.output_dir, _safe_name(str(network["name"])))
    print(f"Collection {network['name']} (id {network['id']}): "
          f"{len(collectors)} collector(s), downloading {', '.join(kinds)}")

    n_ok = n_missing = n_failed = 0
    for collector in collectors:
        name = str(collector.get("name") or collector.get("id"))
        ctype = collector.get("type") or ""
        print(f"\n[{collector.get('id')}] {name} ({ctype})")
        collector_url = (f"{gw}/collector/v1/file-gateway/networks/{network['id']}"
                         f"/collectors/{collector.get('id')}")
        for kind in kinds:
            suffix, file_suffix = DOWNLOADS[kind]
            path = os.path.join(base_dir, _safe_name(name), f"{_safe_name(name)}-{file_suffix}")
            if os.path.exists(path) and not args.force:
                print(f"  {kind:<7} exists, skipped (use --force): {path}")
                continue
            try:
                size = download_artifact(session, f"{collector_url}/{suffix}", token, ctype, path)
            except (DownloadError, requests.RequestException) as e:
                n_failed += 1
                print(f"  {kind:<7} FAILED: {e}")
                continue
            if size is None:
                n_missing += 1
                print(f"  {kind:<7} not available (HTTP 404)")
            else:
                n_ok += 1
                print(f"  {kind:<7} {size:>10,} bytes -> {path}")

    print(f"\nDone: {n_ok} file(s) downloaded to {base_dir}, {n_missing} not available, "
          f"{n_failed} failed.")
    if n_failed:
        return 1
    if n_ok == 0 and n_missing:
        sys.stdout.flush()
        print("Nothing was downloaded; the collectors may not have run yet.", file=sys.stderr)
        return 1
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    """Parse arguments, list or download collector files, and return the exit code."""
    parser = argparse.ArgumentParser(
        description="Download collector logs, databases, and record files from a "
                    "Crosswork Planning collection.",
        epilog=(
            "Credentials: --jwt FILE, else ~/.crosswork/<ip>.jwt when neither --username nor\n"
            f"--password is given, else CLI flags > environment variables ({ENV_USERNAME},\n"
            f"{ENV_PASSWORD}) > interactive prompt.\n"
            "Files are saved as <output-dir>/<collection>/<collector>/<collector>-<file>.\n"
            "\n"
            "Examples:\n"
            "  cp_collect_log.py --ip 192.0.2.10 -k --list-collections\n"
            "  cp_collect_log.py --ip 192.0.2.10 -k -c sr_topo_igp --list-collectors\n"
            "  cp_collect_log.py --ip 192.0.2.10 -k -c sr_topo_igp\n"
            "  cp_collect_log.py --ip 192.0.2.10 -k -c sr_topo_igp \\\n"
            "      --collector-type TOPO_IGP --download logs db -o ./out"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--ip", required=True, help="Crosswork IP address or hostname")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT,
                        help=f"HTTPS port (default {DEFAULT_PORT})")
    parser.add_argument("-c", "--collection",
                        help="Collection (network) name, e.g. sr_topo_igp, or its numeric ID")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--list-collections", action="store_true",
                      help="List the collections on the controller and exit")
    mode.add_argument("--list-collectors", action="store_true",
                      help="List the collectors in --collection (honoring the collector "
                           "filters) and exit")
    parser.add_argument("--collector", action="append", metavar="NAME",
                        help="Only this collector name (repeatable), e.g. IGP-sr_topo_igp")
    parser.add_argument("--collector-type", action="append", metavar="TYPE", type=str.upper,
                        help="Only this collector type (repeatable), e.g. TOPO_IGP")
    parser.add_argument("--collector-id", action="append", type=int, metavar="ID",
                        help="Only this collector ID (repeatable)")
    parser.add_argument("--download", nargs="+", choices=sorted(DOWNLOADS) + ["all"],
                        default=["all"], help="What to download (default: all = logs db record)")
    parser.add_argument("-o", "--output-dir", default=".", help="Output directory (default: .)")
    parser.add_argument("-f", "--force", action="store_true", help="Overwrite existing files")
    parser.add_argument("--jwt", metavar="FILE",
                        help="JWT file (default when no credentials are given: "
                             "~/.crosswork/<ip>.jwt)")
    parser.add_argument("--username", "-u", default=None,
                        help=f"Username (or set {ENV_USERNAME})")
    parser.add_argument("--password", "-p", default=None,
                        help=f"Password (or set {ENV_PASSWORD}; will prompt if omitted)")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT,
                        help=f"HTTP timeout in seconds (default {DEFAULT_TIMEOUT})")
    parser.add_argument("--cacert", metavar="FILE",
                        help="CA bundle used to verify the server certificate")
    parser.add_argument("-k", "--insecure", action="store_true",
                        help="Disable SSL certificate verification (not recommended)")
    args = parser.parse_args(argv)

    if not args.collection and not args.list_collections:
        parser.error("--collection is required (or use --list-collections)")
    if args.insecure and args.cacert:
        parser.error("use either --cacert or --insecure, not both")

    if args.insecure:
        print("WARNING: SSL verification disabled", file=sys.stderr)
    verify_ssl = False if args.insecure else (args.cacert or True)
    session = _create_session(verify_ssl=verify_ssl, timeout=args.timeout)
    gw = f"https://{args.ip}:{args.port}/cp/apiGateway"

    try:
        token = _token_from_args(args, verify_ssl)
        networks = list_networks(session, gw, token)

        # List mode: print collections or collectors and exit
        if args.list_collections:
            print_collections(networks)
            return 0

        network = find_network(networks, args.collection)
        collectors = list_collectors(session, gw, token, network["id"])
        selected = select_collectors(collectors, args.collector, args.collector_type,
                                     args.collector_id)
        if args.list_collectors:
            print_collectors(network, selected)
            return 0

        # Download mode
        if not selected:
            raise CollectorLogError(
                f"No collector in '{network['name']}' matches the selection; "
                "use --list-collectors to see them")
        return _download_collection(session, gw, token, network, selected, args)
    except (CollectorLogError, requests.RequestException, OSError) as e:
        sys.stdout.flush()
        print(f"Error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
