import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

spec = importlib.util.spec_from_file_location(
    'configure_ubuntu_archives', Path(__file__).with_name('configure-ubuntu-archives.py'))
archives = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archives)


class ArchiveConfigurationTests(unittest.TestCase):
    def test_rewrites_only_complete_transport_tokens(self):
        original = ('Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\n'
                    'Suites: noble noble-updates\nComponents: main universe\n'
                    'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n')
        expected = original.splitlines()
        expected[1] = 'URIs: https://azure.archive.ubuntu.com/ubuntu'
        self.assertEqual(archives.rewrite_source_text(original), '\n'.join(expected) + '\n')

    def test_all_original_suite_and_trust_fields_survive_cloud_transport_selection(self):
        for transport in ('mirror+file:/etc/apt/apt-mirrors.txt',
                          'mirror+file:/etc/apt/apt-security-mirrors.txt',
                          'http://archive.ubuntu.com/ubuntu', 'https://archive.ubuntu.com/ubuntu',
                          'http://security.ubuntu.com/ubuntu', 'https://security.ubuntu.com/ubuntu',
                          'http://azure.archive.ubuntu.com/ubuntu', 'https://azure.archive.ubuntu.com/ubuntu'):
            for suffix in ('', '/'):
                original = ('Types: deb\nURIs: ' + transport + suffix + '\n'
                            'Suites: noble noble-updates noble-backports noble-security\n'
                            'Components: main restricted universe multiverse\n'
                            'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n')
                expected = original.splitlines()
                expected[1] = 'URIs: https://azure.archive.ubuntu.com/ubuntu' + suffix
                self.assertEqual(archives.rewrite_source_text(original), '\n'.join(expected) + '\n')

    def test_hostname_mentions_in_other_urls_and_comments_are_unchanged(self):
        for value in (
            'https://evil.example/?next=http://azure.archive.ubuntu.com/ubuntu',
            'http://azure.archive.ubuntu.com.evil.example/ubuntu',
            'http://azure.archive.ubuntu.com@evil.example/ubuntu',
            '# http://azure.archive.ubuntu.com/ubuntu',
            'https://packages.microsoft.com/repos/azure-cli',
        ):
            with self.subTest(value=value):
                self.assertEqual(archives.rewrite_source_text(value), value)

    def make_fixture(self, directory):
        root = Path(directory)
        (root / 'etc/apt/sources.list.d').mkdir(parents=True)
        (root / 'etc/os-release').write_text('ID=ubuntu\nVERSION_CODENAME=noble\n')
        (root / 'etc/hosts').write_text('127.0.0.1 localhost\n::1 localhost6\n')
        (root / 'etc/apt/sources.list.d/ubuntu.sources').write_text(
            'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\n'
            'Suites: noble noble-updates noble-security\nComponents: main universe\n'
            'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n')
        return root

    @staticmethod
    def dns_response(url, timeout):
        query = parse_qs(urlsplit(url.full_url).query)
        hostname = query['name'][0]
        if query.get('cd') != ['false'] or query.get('edns_client_subnet') != ['0.0.0.0/0']:
            raise AssertionError('DNS validation and privacy parameters must remain enabled')
        return io.BytesIO(json.dumps({'Status': 0, 'CD': False, 'TC': False,
                                    'Answer': [{'name': hostname + '.', 'type': 1,
                                                'TTL': 60, 'data': '185.125.190.81'}]}).encode())

    def fixture_patches(self, root):
        stack = contextlib.ExitStack()
        stack.enter_context(patch.object(archives, 'Path', side_effect=lambda p: root / str(p).lstrip('/')))
        stack.enter_context(patch.object(archives.os, 'geteuid', return_value=0))
        stack.enter_context(patch.dict(os.environ, {'GITHUB_ACTIONS': 'true', 'RUNNER_OS': 'Linux',
                                                   'RUNNER_ENVIRONMENT': 'github-hosted'}))
        stack.enter_context(patch.object(archives, 'urlopen', side_effect=self.dns_response))
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        return stack

    def test_preserves_other_hosts_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.make_fixture(directory)
            with self.fixture_patches(root):
                archives.configure()
                first = (root / 'etc/hosts').read_text()
                archives.configure()
                self.assertEqual((root / 'etc/hosts').read_text(), first)
                self.assertTrue(first.startswith('127.0.0.1 localhost\n::1 localhost6\n'))
                self.assertEqual(first.count('# BEGIN NZILA_CI_UBUNTU'), 1)
                self.assertIn('185.125.190.81 azure.archive.ubuntu.com', first)
                self.assertIn('Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
                              (root / 'etc/apt/sources.list.d/ubuntu.sources').read_text())

    def test_follows_only_the_exact_cname_chain_the_resolver_returned(self):
        cname = lambda name, target, ttl=60: {'name': name + '.', 'type': 5, 'TTL': ttl, 'data': target + '.'}
        a = lambda name, address, ttl=300: {'name': name + '.', 'type': 1, 'TTL': ttl, 'data': address}
        cdn = 'archive.ubuntu.com.cdn.cloudflare.net'
        answer = lambda *records: {'Status': 0, 'CD': False, 'TC': False, 'Answer': list(records)}
        # The measured shape: archive.ubuntu.com is a CDN alias.
        self.assertEqual(
            archives.validated_resolution('archive.ubuntu.com', answer(
                cname('archive.ubuntu.com', cdn), a(cdn, '104.20.28.246'), a(cdn, '172.66.152.176'))),
            (['104.20.28.246', '172.66.152.176'], 60))
        # Direct A records still work.
        self.assertEqual(
            archives.validated_resolution('archive.ubuntu.com', answer(a('archive.ubuntu.com', '91.189.91.83'))),
            (['91.189.91.83'], 300))
        refused = [
            # A records owned by a name outside the chain are never accepted.
            answer(cname('archive.ubuntu.com', cdn), a('attacker.example', '203.0.113.9')),
            answer(a('attacker.example', '203.0.113.9')),
            # Ambiguous, looping and over-long chains.
            answer(cname('archive.ubuntu.com', cdn), cname('archive.ubuntu.com', 'other.example'), a(cdn, '104.20.28.246')),
            answer(cname('archive.ubuntu.com', cdn), cname(cdn, 'archive.ubuntu.com')),
            answer(*[cname('archive.ubuntu.com' if i == 0 else f'hop{i}.example', f'hop{i + 1}.example') for i in range(10)],
                   a('hop10.example', '104.20.28.246')),
            # Every record used needs a positive TTL, including the alias.
            answer(cname('archive.ubuntu.com', cdn, ttl=0), a(cdn, '104.20.28.246')),
            # Upstream failure or a truncated answer is never accepted.
            {'Status': 2, 'CD': False, 'Answer': [a('archive.ubuntu.com', '91.189.91.83')]},
            {'Status': 0, 'CD': False, 'TC': True, 'Answer': [a('archive.ubuntu.com', '91.189.91.83')]},
        ]
        for data in refused:
            self.assertIsNone(archives.validated_resolution('archive.ubuntu.com', data), data)
        # A private address at the end of a valid chain is refused outright.
        with self.assertRaises(SystemExit):
            archives.validated_resolution('archive.ubuntu.com', answer(cname('archive.ubuntu.com', cdn), a(cdn, '10.1.2.3')))

    def test_refuses_private_dns_answers_without_writing_hosts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.make_fixture(directory)
            before = (root / 'etc/hosts').read_bytes()
            response = {'Status': 0, 'CD': False, 'Answer': [
                {'name': 'azure.archive.ubuntu.com.', 'type': 1, 'TTL': 60, 'data': '10.1.2.3'}]}
            with self.fixture_patches(root), patch.object(
                    archives, 'urlopen', return_value=io.BytesIO(json.dumps(response).encode())):
                with self.assertRaises(SystemExit):
                    archives.configure()
            self.assertEqual((root / 'etc/hosts').read_bytes(), before)

    def test_retries_upstream_servfail_without_disabling_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.make_fixture(directory)
            calls = []
            def transient(request, timeout):
                calls.append(request.full_url)
                if request.full_url.startswith('https://dns.google/'):
                    return io.BytesIO(json.dumps({'Status': 2, 'CD': False, 'TC': False}).encode())
                return self.dns_response(request, timeout)
            with self.fixture_patches(root), patch.object(archives, 'urlopen', side_effect=transient):
                archives.configure()
            self.assertEqual(len(calls), 2)
            self.assertIn('cloudflare-dns.com', calls[1])
            self.assertIn('185.125.190.81 azure.archive.ubuntu.com', (root / 'etc/hosts').read_text())

    def test_exhausted_resolvers_fail_without_changing_hosts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.make_fixture(directory)
            before = (root / 'etc/hosts').read_bytes()
            def unavailable(request, timeout):
                return io.BytesIO(json.dumps({'Status': 2, 'CD': False, 'TC': False}).encode())
            with self.fixture_patches(root), patch.object(archives, 'time') as clock, patch.object(
                    archives, 'urlopen', side_effect=unavailable) as resolver:
                with self.assertRaises(SystemExit):
                    archives.configure()
                self.assertEqual(resolver.call_count, 6)
                self.assertEqual(clock.sleep.call_count, 2)
            self.assertEqual((root / 'etc/hosts').read_bytes(), before)

    def test_refuses_existing_unowned_archive_host_entries(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.make_fixture(directory)
            hosts = root / 'etc/hosts'
            hosts.write_text('127.0.0.1 localhost\n185.125.190.82 azure.archive.ubuntu.com\n')
            before = hosts.read_bytes()
            with self.fixture_patches(root), self.assertRaises(SystemExit):
                archives.configure()
            self.assertEqual(hosts.read_bytes(), before)

    def test_refuses_self_hosted_and_non_ci_execution(self):
        for values in ({'GITHUB_ACTIONS': 'false'}, {'RUNNER_ENVIRONMENT': 'self-hosted'}):
            with patch.dict(os.environ, {'GITHUB_ACTIONS': 'true', 'RUNNER_OS': 'Linux',
                                         'RUNNER_ENVIRONMENT': 'github-hosted', **values}):
                with self.assertRaises(SystemExit):
                    archives.configure()


if __name__ == '__main__':
    unittest.main()
