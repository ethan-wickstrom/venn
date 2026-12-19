import hashlib
import io
import json
import os
import subprocess
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import dedent
from unittest.mock import patch


class PagesGate(unittest.TestCase):
    def test_run_listing(self):
        workflow = Path('.github/workflows/pages.yml').read_text()
        self.assertEqual(workflow.count('run: *check_archive'), 2)
        block = workflow.split('run: &check_archive |\n')[1].split('\n  stage:')[0]
        gate = compile(dedent(block), 'pages.yml', 'exec')
        def wrap(data, year, extra=False):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w') as bundle:
                bundle.writestr(zipfile.ZipInfo('artifact.tar', (year, 1, 1, 0, 0, 0)), data)
                if extra:
                    bundle.writestr('extra', b'')
            return buf.getvalue()

        tar = b'reviewed tar bytes'
        first = wrap(tar, 2025)
        second = wrap(tar, 2026)
        self.assertNotEqual(first, second)
        sha = 'c' * 64
        source = dict(id=3, run_attempt=1, event='workflow_dispatch', path='.github/workflows/pages.yml',
                      conclusion='success', head_repository=dict(full_name='a/b'), head_branch='main', head_sha=sha)
        receipt = f'3/{sha}/9/{hashlib.sha256(first).hexdigest()}/{hashlib.sha256(tar).hexdigest()}'
        original = dict(id=9, name='pages-review', expired=False, workflow_run=dict(id=3, head_sha=sha),
                        digest='sha256:' + hashlib.sha256(first).hexdigest())
        digest = 'sha256:' + hashlib.sha256(second).hexdigest()
        site = dict(id=1, name='github-pages', expired=False, digest=digest)
        other = dict(id=2, name='notes')

        def check(listing, valid=False, error=None, jobs=('verify', 'stage', 'publish'),
                  review=receipt, origin=source, head=sha, data=None, prior=original, attempt='1',
                  packaged=tar, copy_id='1', copy_zip=digest[7:], dispatch=sha, revision=sha):
            for job in jobs:
                with self.subTest(job=job, listing=listing, error=error), TemporaryDirectory() as folder:
                    publish = job == 'publish'
                    payload = data if data is not None else (second if publish else first)
                    pages = json.loads(json.dumps(listing))
                    if not publish:
                        for page in pages:
                            for item in (page or {}).get('artifacts', []):
                                if item and item.get('name') == 'github-pages':
                                    item['name'] = 'pages-review'
                                    if item['id'] == 1:
                                        item['id'] = 9
                                    if item.get('digest') == digest:
                                        item['digest'] = original['digest']
                    responses = {
                        'actions/runs/3': json.dumps(origin),
                        f'actions/runs/{4 if publish else 3}/artifacts?per_page=100': json.dumps(pages),
                        f'actions/artifacts/{1 if publish else 9}/zip': payload,
                        'actions/artifacts/9': json.dumps(prior),
                        'git/ref/heads/main': json.dumps(dict(object=dict(sha=head)))
                    }
                    def api(command, timeout):
                        if error:
                            raise error
                        self.assertEqual(command[:2], ['gh', 'api'])
                        if '?' in command[2]:
                            self.assertEqual(command[3:], ['--paginate', '--slurp'])
                        return responses[command[2].removeprefix('repos/a/b/')]
                    summary = Path(folder, 'summary')
                    if job == 'verify':
                        Path(folder, 'artifact.tar').write_bytes(packaged)
                    env = dict(GITHUB_JOB=job, GITHUB_RUN_ID='3' if job == 'verify' else '4', GITHUB_REPOSITORY='a/b',
                               GITHUB_RUN_ATTEMPT=attempt, GITHUB_SHA=dispatch, SITE_REVISION=revision,
                               RUNNER_TEMP=folder, REVIEW=review,
                               GITHUB_STEP_SUMMARY=str(summary), EXPECTED_ID=copy_id if publish else '9',
                               EXPECTED_ZIP=copy_zip)
                    with patch.dict(os.environ, env), patch('subprocess.check_output', side_effect=api):
                        if valid:
                            exec(gate, {})
                            if job == 'verify':
                                self.assertEqual(summary.read_text(), f'Review `{receipt}`\n')
                            if job == 'stage':
                                self.assertEqual(Path(folder, 'artifact.tar').read_bytes(), tar)
                        else:
                            with self.assertRaises((SystemExit, subprocess.CalledProcessError)):
                                exec(gate, {})
                            self.assertFalse(summary.exists())
                            if job == 'stage':
                                self.assertFalse(Path(folder, 'artifact.tar').exists())

        one = [dict(total_count=1, artifacts=[site])]
        check(one, valid=True)
        check([dict(total_count=2, artifacts=[item]) for item in (other, site)], valid=True)
        check(one, error=subprocess.CalledProcessError(1, 'gh'))
        for total in (True, 1.0, '1', 2):
            check([dict(total_count=total, artifacts=[site])])
        for item in [None, site, dict(site, id=2),
                     *(dict(other, id=i) for i in (None, 0, -1, True, '2')),
                     *(dict(other, name=n) for n in (None, 7, '', '  '))]:
            check([dict(total_count=2, artifacts=[site, item])])
        check([None])
        check([dict(total_count=1, artifacts={})])
        for item in (other, dict(site, expired=True), dict(site, id=2), dict(site, digest=None)):
            check([dict(total_count=1, artifacts=[item])])
        check([dict(total_count=1, artifacts=[dict(site, digest='sha256:' + 'b' * 64)])], jobs=('publish',))
        check([dict(total_count=1, artifacts=[dict(id=1, name='github-pages', expired=False)])])
        check([dict(total_count=2, artifacts=[item]) for item in (site, dict(site, id=5))])
        check(one, data=b'corrupt')
        check(one, jobs=('verify',), packaged=b'different local tar')
        check(one, jobs=('stage',), review=receipt.replace('/9/', '/8/'))
        check(one, jobs=('stage', 'publish'), review=receipt.replace(original['digest'][7:], '0' * 64))
        check(one, jobs=('publish',), copy_id='9')
        check(one, jobs=('publish',), copy_zip='0' * 64)
        for change in (dict(id=8), dict(digest=None), dict(digest=digest), dict(workflow_run=dict(id=4))):
            check(one, jobs=('publish',), prior=dict(original, **change))
        for invalid in (sha[:40], sha[:-1], '0' * 64, 'g' * 64):
            check(one, dispatch=invalid, revision=invalid, review=receipt.replace(sha, invalid),
                  origin=dict(source, head_sha=invalid), head=invalid,
                  prior=dict(original, workflow_run=dict(id=3, head_sha=invalid)))
            check(one, jobs=('stage', 'publish'), review=receipt.replace(sha, invalid))
        check(one, jobs=('verify',), revision=sha[:-1])
        check(one, jobs=('publish',), prior=dict(original, workflow_run=dict(id=3, head_sha=sha[:-1])))
        for change in (dict(id=8), dict(head_sha='d' * 64), dict(event='push'), dict(path='other'),
                       dict(head_repository=dict(full_name='fork/b')), dict(head_branch='other'),
                       dict(conclusion='failure'), dict(run_attempt=2)):
            check(one, jobs=('stage', 'publish'), origin=dict(source, **change))
        for bad in ('', receipt.replace(sha, 'e' * 64), '4' + receipt[1:], receipt[:-64] + '0' * 64):
            check(one, jobs=('stage', 'publish'), review=bad)
        check(one, jobs=('stage', 'publish'), attempt='2')
        check(one, jobs=('publish',), head='f' * 64)
        check(one, jobs=('publish',), prior=dict(original, expired=True))
        for bad in (wrap(b'other', 2026), wrap(tar, 2026, extra=True)):
            changed = dict(site, digest='sha256:' + hashlib.sha256(bad).hexdigest())
            check([dict(total_count=1, artifacts=[changed])], jobs=('publish',), data=bad,
                  copy_zip=changed['digest'][7:])


if __name__ == '__main__':
    unittest.main()
