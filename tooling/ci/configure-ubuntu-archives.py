#!/usr/bin/env python3
"""Select the HTTPS Ubuntu cloud mirror on disposable GitHub-hosted runners.

The public archive HTTPS route has repeatedly failed on the hosted runner,
while the Ubuntu Azure cloud mirror serves the same signed suite metadata over HTTPS. Preserve suites, components and Signed-By directives;
only replace Ubuntu archive transport URIs. Never change package trust policy.
"""
import json
import ipaddress
import os
import re
import subprocess
import stat
import time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from urllib.error import URLError


def rewrite_source_text(text: str) -> str:
    transports = {
        'mirror+file:/etc/apt/apt-mirrors.txt': 'https://azure.archive.ubuntu.com/ubuntu',
        'mirror+file:/etc/apt/apt-security-mirrors.txt': 'https://azure.archive.ubuntu.com/ubuntu',
        'http://azure.archive.ubuntu.com/ubuntu': 'https://azure.archive.ubuntu.com/ubuntu',
        'https://azure.archive.ubuntu.com/ubuntu': 'https://azure.archive.ubuntu.com/ubuntu',
        'http://archive.ubuntu.com/ubuntu': 'https://azure.archive.ubuntu.com/ubuntu',
        'http://security.ubuntu.com/ubuntu': 'https://azure.archive.ubuntu.com/ubuntu',
        'https://archive.ubuntu.com/ubuntu': 'https://azure.archive.ubuntu.com/ubuntu',
        'https://security.ubuntu.com/ubuntu': 'https://azure.archive.ubuntu.com/ubuntu',
    }
    transports.update({before + '/': after + '/' for before, after in list(transports.items())})
    # Only a whole whitespace-delimited APT URI can match. A hostname inside
    # a query, userinfo, unrelated URL or another hostname is never rewritten.
    return ''.join(
        line if line.lstrip().startswith('#')
        else re.sub(r'\S+', lambda match: transports.get(match.group(0), match.group(0)), line)
        for line in text.splitlines(keepends=True)
    )


MAX_CNAME_HOPS = 8


def validated_resolution(hostname: str, data: dict):
    """Addresses and minimum TTL for hostname from one validated DNS-JSON answer, or None.

    The official archive may be served through a CNAME (archive.ubuntu.com now resolves via a CDN name). Follow
    exactly the CNAME chain the resolver returned, starting at hostname: each link must be the single CNAME owned
    by the current name, the chain is bounded and acyclic, and only A records owned by the final name are accepted.
    Every record used must carry a positive TTL. Records for unrelated names are ignored and never followed.
    """
    if data.get('Status') != 0 or data.get('CD') is not False or data.get('TC'):
        return None
    records = [answer for answer in data.get('Answer', []) if isinstance(answer, dict)]
    owner = lambda answer: str(answer.get('name', '')).rstrip('.').lower()
    current, seen, used = hostname.lower(), {hostname.lower()}, []
    for _ in range(MAX_CNAME_HOPS + 1):
        aliases = [answer for answer in records if answer.get('type') == 5 and owner(answer) == current]
        if not aliases:
            break
        if len(aliases) != 1:
            return None
        target = str(aliases[0].get('data', '')).rstrip('.').lower()
        if not target or target in seen:
            return None
        seen.add(target)
        used.append(aliases[0])
        current = target
    else:
        return None
    answers = [answer for answer in records if answer.get('type') == 1 and owner(answer) == current]
    if not answers:
        return None
    addresses = sorted({str(ipaddress.ip_address(answer['data'])) for answer in answers})
    if any(not ipaddress.ip_address(address).is_global
           or ipaddress.ip_address(address).version != 4 for address in addresses):
        raise SystemExit('Only public IPv4 archive addresses are accepted')
    used += answers
    if any(int(answer.get('TTL', 0)) <= 0 for answer in used):
        return None
    return addresses, min(int(answer['TTL']) for answer in used)


def configure_archive_resolution() -> list[dict]:
    """Keep normal TLS/GPG trust while avoiding the runner's failing resolver."""
    resolutions = []
    for hostname in ('azure.archive.ubuntu.com',):
        query = urlencode({'name': hostname, 'type': 'A', 'cd': 'false',
                           'edns_client_subnet': '0.0.0.0/0'})
        # Default HTTPS validation remains enabled for both public resolvers.
        # A transient upstream SERVFAIL never becomes an accepted DNS answer.
        addresses, minimum_ttl = [], 0
        last_status = 'no response'
        for attempt in range(3):
            for endpoint in ('https://dns.google/resolve?',
                             'https://cloudflare-dns.com/dns-query?'):
                try:
                    request = Request(endpoint + query, headers={'Accept': 'application/dns-json'})
                    with urlopen(request, timeout=30) as response:
                        data = json.loads(response.read(65536))
                except (URLError, TimeoutError):
                    last_status = 'transport failure'
                    continue
                last_status = str({key: data.get(key) for key in ('Status', 'CD', 'TC')})
                resolved = validated_resolution(hostname, data)
                if not resolved:
                    continue
                addresses, minimum_ttl = resolved
                break
            if addresses:
                break
            if attempt < 2:
                time.sleep(2 ** attempt)
        if not addresses:
            raise SystemExit('Validated public DNS unavailable for ' + hostname + ': ' + last_status)
        resolutions.append({'hostname': hostname, 'addresses': addresses,
                            'minimumTtl': minimum_ttl})

    hosts = Path('/etc/hosts')
    original = hosts.read_text()
    retained = re.sub(r'(?ms)^# BEGIN NZILA_CI_UBUNTU\n.*?^# END NZILA_CI_UBUNTU\n?', '', original)
    names = {item['hostname'] for item in resolutions}
    if any(names.intersection(line.split('#', 1)[0].split()[1:]) for line in retained.splitlines()):
        raise SystemExit('An unowned Ubuntu hosts entry requires review')
    lines = ['# BEGIN NZILA_CI_UBUNTU']
    lines += [address + ' ' + item['hostname'] for item in resolutions for address in item['addresses']]
    lines += ['# END NZILA_CI_UBUNTU']
    hosts.write_text(retained.rstrip('\n') + '\n' + '\n'.join(lines) + '\n')
    return resolutions


# Bounded downloads on the disposable runner, without changing transport trust.
# apt-config reports both global and apt-get-specific settings; no proxy or full
# configuration dump is logged. The workflow's existing 15-minute process bound remains.
APT_NETWORK_POLICY = {
    'Acquire::Retries': 3,
    'Acquire::http::Timeout': 30,
    'Acquire::https::Timeout': 30,
    'Binary::apt-get::Acquire::Retries': 3,
    'Binary::apt-get::Acquire::http::Timeout': 30,
    'Binary::apt-get::Acquire::https::Timeout': 30,
}
# Hosted images use zz-retries; apply our owned bounds after that file, then
# retain the effective-value check so later overrides still refuse.
APT_NETWORK_CONFIG = '/etc/apt/apt.conf.d/zzzz-nzila-ci-ubuntu-network'


def configure_apt_network() -> dict[str, int]:
    expected = '// Nzila disposable CI download bounds; TLS and signature policy unchanged.\n'
    expected += ''.join(f'{name} "{value}";\n' for name, value in APT_NETWORK_POLICY.items())
    target = Path(APT_NETWORK_CONFIG)
    if target.is_symlink():
        raise SystemExit('APT_NETWORK_POLICY_UNOWNED_FILE_REFUSED')
    try:
        descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    except FileExistsError:
        try:
            descriptor = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(descriptor, 'r') as existing:
                if not stat.S_ISREG(os.fstat(existing.fileno()).st_mode) or existing.read(len(expected) + 1) != expected:
                    raise SystemExit('APT_NETWORK_POLICY_UNOWNED_FILE_REFUSED')
        except OSError:
            raise SystemExit('APT_NETWORK_POLICY_UNOWNED_FILE_REFUSED') from None
    except OSError:
        raise SystemExit('APT_NETWORK_POLICY_UNOWNED_FILE_REFUSED') from None
    else:
        with os.fdopen(descriptor, 'w') as created:
            created.write(expected)
    arguments = ['apt-config', 'shell']
    names = {}
    for index, key in enumerate(APT_NETWORK_POLICY):
        name = f'NZILA_APT_{index}'
        names[name] = key
        arguments += [name, key]
    try:
        observed = subprocess.run(arguments, capture_output=True, text=True, timeout=10, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise SystemExit('APT_NETWORK_EFFECTIVE_CONFIG_UNAVAILABLE') from None
    if observed.returncode != 0:
        raise SystemExit('APT_NETWORK_EFFECTIVE_CONFIG_UNAVAILABLE')
    values = {}
    for line in observed.stdout.splitlines():
        match = re.fullmatch(r"(NZILA_APT_[0-9]+)='([0-9]+)'", line)
        if not match or match[1] not in names or names[match[1]] in values:
            raise SystemExit('APT_NETWORK_EFFECTIVE_CONFIG_MALFORMED')
        values[names[match[1]]] = int(match[2])
    if values != APT_NETWORK_POLICY:
        raise SystemExit('APT_NETWORK_EFFECTIVE_CONFIG_MISMATCH')
    return values


def configure() -> None:
    if (os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_OS') != 'Linux'
            or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'):
        raise SystemExit('This operation is restricted to disposable Linux GitHub-hosted runners')
    if os.geteuid() != 0:
        raise SystemExit('APT source configuration requires the runner root account')
    release = dict(
        line.split('=', 1) for line in Path('/etc/os-release').read_text().splitlines()
        if '=' in line
    )
    if release.get('ID', '').strip('"') != 'ubuntu':
        raise SystemExit('An Ubuntu runner is required')

    paths = [Path('/etc/apt/sources.list')]
    paths += sorted(Path('/etc/apt/sources.list.d').glob('*.list'))
    paths += sorted(Path('/etc/apt/sources.list.d').glob('*.sources'))
    changed = []
    official_found = False
    for path in paths:
        if not path.is_file():
            continue
        original = path.read_text()
        updated = rewrite_source_text(original)
        active_tokens = {token for line in updated.splitlines()
                         if not line.lstrip().startswith('#') for token in line.split()}
        obsolete_transports = {
            'mirror+file:/etc/apt/apt-mirrors.txt',
            'mirror+file:/etc/apt/apt-security-mirrors.txt',
            'http://azure.archive.ubuntu.com/ubuntu',
            'http://archive.ubuntu.com/ubuntu',
            'https://archive.ubuntu.com/ubuntu',
            'http://security.ubuntu.com/ubuntu',
            'https://security.ubuntu.com/ubuntu',
        }
        obsolete_transports |= {uri + '/' for uri in list(obsolete_transports)}
        if active_tokens.intersection(obsolete_transports):
            raise SystemExit('An unconverted Ubuntu mirror remains; refusing partial configuration')
        official_transports = {'https://azure.archive.ubuntu.com/ubuntu'}
        official_transports |= {uri + '/' for uri in list(official_transports)}
        official_found |= bool(active_tokens.intersection(official_transports))
        if updated != original:
            path.write_text(updated)
            changed.append(str(path))
    if not official_found:
        raise SystemExit('No official Ubuntu archive source was configured')
    resolutions = configure_archive_resolution()
    network = configure_apt_network()
    print(json.dumps({'configured': 'official-ubuntu-https-archives', 'filesChanged': changed,
                      'archiveResolution': resolutions, 'aptNetworkEffective': network, 'signaturePolicyChanged': False,
                      'tlsVerificationChanged': False, 'testSelectionChanged': False}))


if __name__ == '__main__':
    configure()
