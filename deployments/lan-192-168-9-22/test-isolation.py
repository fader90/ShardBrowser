#!/usr/bin/env python3
"""Real socket collision test plus Compose/container identity regression tests."""
import copy
import importlib.util
import json
from pathlib import Path
import socket
import subprocess
import unittest
from prepare import ARCHIVE

spec = importlib.util.spec_from_file_location('isolated',Path(__file__).with_name('deploy-isolated.py'))
isolated = importlib.util.module_from_spec(spec)
spec.loader.exec_module(isolated)


class IsolationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.service = ARCHIVE/'packages/services/ai-docker/liaoyi-ai-assistant-docker'
        cls.config = json.loads(subprocess.check_output(['docker','compose','--env-file','.env',
            'config','--format','json'],cwd=cls.service,text=True))

    def test_new_compose_uses_isolated_identity_ports_and_paths(self):
        isolated.validate_compose(self.config)

    def test_original_project_8999_is_left_running(self):
        isolated.validate_containers([{'Name':'/liaoyi-shared-cache','State':{'Running':True},
            'NetworkSettings':{'Ports':{'8787/tcp':[{'HostPort':'8999','HostIp':'0.0.0.0'}]}}}])

    def test_foreign_docker_publication_on_18999_is_rejected(self):
        with self.assertRaises(ValueError):
            isolated.validate_containers([{'Name':'/other-project','State':{'Running':True},
                'NetworkSettings':{'Ports':{'80/tcp':[{'HostPort':'18999','HostIp':'0.0.0.0'}]}}}])

    def test_existing_name_is_rejected_even_if_stopped(self):
        with self.assertRaises(ValueError):
            isolated.validate_containers([{'Name':'/'+isolated.PROJECT,'State':{'Running':False}}])

    def test_old_host_port_configuration_is_rejected(self):
        config = copy.deepcopy(self.config)
        config['services'][isolated.SERVICE]['ports'][0]['published'] = '8999'
        with self.assertRaises(ValueError):
            isolated.validate_compose(config)

    def test_original_data_path_is_rejected(self):
        config = copy.deepcopy(self.config)
        for mount in config['services'][isolated.SERVICE]['volumes']:
            if mount['target'] == '/data':
                mount['source'] = '/app/ws-ai-docker/data'
        with self.assertRaises(ValueError):
            isolated.validate_compose(config)

    def test_original_container_name_is_rejected(self):
        config = copy.deepcopy(self.config)
        config['services'][isolated.SERVICE]['container_name'] = 'liaoyi-shared-cache'
        with self.assertRaises(ValueError):
            isolated.validate_compose(config)

    def test_os_port_conflict_uses_real_socket_and_leaves_listener_alive(self):
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as listener:
            listener.bind(('127.0.0.1',0))
            listener.listen()
            port = listener.getsockname()[1]
            with self.assertRaises(ValueError):
                isolated.check_bind('127.0.0.1',port)
            with socket.create_connection(('127.0.0.1',port),timeout=1):
                accepted,_ = listener.accept()
                accepted.close()


if __name__ == '__main__':
    unittest.main()
