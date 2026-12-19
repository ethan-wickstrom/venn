import json
import os
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import dedent
from unittest.mock import patch


class PagesGate(unittest.TestCase):
    def test_run_listing(self):
        workflow = Path('.github/workflows/pages.yml').read_text()
        self.assertIn('run: *check_archive', workflow)
        block = workflow.split('run: &check_archive |\n')[1].split('\n  publish:')[0]
        gate = compile(dedent(block), 'pages.yml', 'exec')
        digest = 'sha256:' + 'a' * 64
        site = dict(id=1, name='github-pages', expired=False, digest=digest)
        other = dict(id=2, name='notes')

        def check(listing, valid=False, error=None, jobs=('verify', 'publish')):
            for job in jobs:
                with self.subTest(job=job, listing=listing, error=error), TemporaryDirectory() as folder:
                    output = Path(folder, 'output')
                    env = dict(GITHUB_JOB=job, GITHUB_RUN_ID='3', GITHUB_REPOSITORY='a/b',
                               GITHUB_OUTPUT=str(output), GITHUB_STEP_SUMMARY=str(Path(folder, 'summary')),
                               EXPECTED_ID='1', EXPECTED_DIGEST=digest)
                    with patch.dict(os.environ, env), patch('subprocess.check_output', return_value=json.dumps(listing), side_effect=error):
                        if valid:
                            exec(gate, {})
                            if job == 'verify':
                                self.assertEqual(output.read_text(), f'artifact_id=1\ndigest={digest}\n')
                        else:
                            with self.assertRaises((SystemExit, subprocess.CalledProcessError)):
                                exec(gate, {})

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


if __name__ == '__main__':
    unittest.main()
