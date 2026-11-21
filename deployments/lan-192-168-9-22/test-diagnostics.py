#!/usr/bin/env python3
"""Regression coverage for error stages and credential redaction, not Docker startup emulation."""
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('deploy',Path(__file__).with_name('deploy-isolated.py'))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class DiagnosticsTests(unittest.TestCase):
    def test_real_subprocess_error_has_stage_and_original_detail(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaises(deploy.DeploymentError) as caught:
                deploy.command_output([sys.executable,'-c',"import sys;sys.stderr.write('daemon socket permission denied');sys.exit(3)"],Path(temp),'docker-list')
            self.assertEqual(caught.exception.stage,'docker-list')
            self.assertEqual(caught.exception.code,3)
            self.assertIn('daemon socket permission denied',str(caught.exception))

    def test_real_missing_executable_has_stage(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaises(deploy.DeploymentError) as caught:
                deploy.command_output([str(Path(temp)/'missing-docker')],Path(temp),'compose-config')
            self.assertEqual(caught.exception.stage,'compose-config')

    def test_env_credentials_and_bearer_are_redacted(self):
        with tempfile.TemporaryDirectory() as temp:
            directory=Path(temp)
            (directory/'.env').write_text('CACHE_API_TOKEN=secret-value-abc\nOPENAI_API_KEY="secret-key-def"\n')
            out=deploy.redact('permission denied secret-value-abc secret-key-def Bearer other-secret',directory)
            self.assertNotIn('secret-value-abc',out)
            self.assertNotIn('secret-key-def',out)
            self.assertNotIn('other-secret',out)
            self.assertIn('permission denied',out)

    def test_invalid_json_does_not_echo_config_secrets(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaises(deploy.DeploymentError) as caught:
                deploy.command_json([sys.executable,'-c',"print('secret-json-invalid')"],Path(temp),'compose-config')
            self.assertNotIn('secret-json-invalid',str(caught.exception))
            self.assertIn('invalid JSON',str(caught.exception))

    def test_cli_preserves_build_failure_stage(self):
        with patch.object(deploy,'main',side_effect=deploy.DeploymentError('build','registry image pull failed',9)):
            stderr=io.StringIO()
            with redirect_stderr(stderr):
                code=deploy.cli()
            self.assertEqual(code,9)
            self.assertIn('DEPLOY FAILED [build]: registry image pull failed',stderr.getvalue())

    def test_cli_preserves_compose_diagnostic(self):
        with patch.object(deploy,'main',side_effect=deploy.DeploymentError('compose-config','unknown flag: --format',1)):
            stderr=io.StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(deploy.cli(),1)
            self.assertIn('unknown flag: --format',stderr.getvalue())

    def test_owned_container_is_identified_without_redeployment(self):
        container={'Name':'/'+deploy.PROJECT,'State':{'Running':True},'Config':{'Labels':{
            'com.docker.compose.project':deploy.PROJECT,'com.docker.compose.service':deploy.SERVICE}}}
        with self.assertRaisesRegex(ValueError,'This release container already exists'):
            deploy.validate_containers([container])

    def test_foreign_port_error_identifies_container(self):
        container={'Name':'/original-project','State':{'Running':True},'NetworkSettings':{
            'Ports':{'8787/tcp':[{'HostPort':'18999'}]}}}
        with self.assertRaisesRegex(ValueError,'original-project'):
            deploy.validate_containers([container])


if __name__ == '__main__':
    unittest.main()
