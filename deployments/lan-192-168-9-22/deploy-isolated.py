#!/usr/bin/env python3
"""Start only this isolated new project; reject existing containers/occupied ports."""
import argparse
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys

PROJECT = 'niuniu-lan-192-168-9-22-18999'
SERVICE = 'niuniu-lan-18999'
PORT = 18999
DATA = '/app/'+PROJECT+'/data'
SNAPSHOTS = '/app/'+PROJECT+'/snapshots'


class DeploymentError(Exception):
    def __init__(self, stage, message, code=1):
        super().__init__(message)
        self.stage = stage
        self.code = code


def redact(text, directory):
    """Retain useful Docker errors without echoing env/Compose credentials."""
    values = []
    try:
        lines = (directory/'.env').read_text().splitlines()
    except OSError:
        lines = []
    lines += [key+'='+value for key,value in os.environ.items()]
    for line in lines:
        if '=' not in line or line.lstrip().startswith('#'):
            continue
        key,value = line.split('=',1)
        if re.search(r'TOKEN|API_KEY|SECRET|PASSWORD',key,re.I):
            value = value.strip().strip('\"\'')
            if value:
                values.append(value)
    for value in sorted(values,key=len,reverse=True):
        text = text.replace(value,'[REDACTED]')
    text = re.sub(r'(?i)(Bearer\s+)[^\s\"\']+',r'\1[REDACTED]',text)
    return text[-6000:]


def command_output(command, directory, stage):
    try:
        result = subprocess.run(command,cwd=directory,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    except OSError as error:
        raise DeploymentError(stage,redact(str(error),directory)) from error
    if result.returncode:
        detail = result.stderr.strip() or result.stdout.strip() or 'No diagnostic output'
        raise DeploymentError(stage,'command exit='+str(result.returncode)+'; '+redact(detail,directory),result.returncode)
    return result.stdout


def command_json(command, directory, stage):
    raw = command_output(command,directory,stage)
    try:
        return json.loads(raw)
    except ValueError as error:
        # Rendered config may contain secrets; never dump invalid raw JSON.
        raise DeploymentError(stage,'Command returned invalid JSON; verify Docker Compose v2 support') from error


def validate_compose(config):
    if config.get('name') != PROJECT or set(config.get('services',{})) != {SERVICE}:
        raise ValueError('Compose identity mismatch: expected project='+PROJECT+' service='+SERVICE+
            '; actual project='+str(config.get('name'))+' services='+','.join(config.get('services',{})))
    service = config['services'][SERVICE]
    if service.get('container_name') != PROJECT:
        raise ValueError('Container identity mismatch: expected '+PROJECT+'; actual '+str(service.get('container_name')))
    ports = service.get('ports',[])
    if len(ports) != 1 or str(ports[0].get('published')) != str(PORT) or int(ports[0]['target']) != 8787:
        raise ValueError('Host/container port mapping must be 18999:8787; check PUBLISH_PORT in .env and docker-compose.yml')
    mounts = {entry.get('target'):entry for entry in service.get('volumes',[])}
    for target, expected in [('/data',DATA),('/snapshots',SNAPSHOTS)]:
        entry = mounts.get(target,{})
        if entry.get('type') != 'bind' or entry.get('source') != expected:
            raise ValueError('Dedicated bind mount required for '+target+': expected '+expected+'; actual '+str(entry.get('source')))
    return service


def validate_containers(containers):
    for container in containers:
        if container.get('Name','').lstrip('/') == PROJECT:
            labels = container.get('Config',{}).get('Labels') or {}
            own = labels.get('com.docker.compose.project') == PROJECT and labels.get('com.docker.compose.service') == SERVICE
            state = 'running' if container.get('State',{}).get('Running') else 'stopped'
            if own:
                raise ValueError('This release container already exists ('+state+'). No redeployment performed. Inspect: docker logs --tail=100 '+PROJECT)
            raise ValueError('Container name '+PROJECT+' belongs to another or unlabelled container; choose an independent name instead of replacing it')
        if not container.get('State',{}).get('Running'):
            continue
        for values in container.get('NetworkSettings',{}).get('Ports',{}).values():
            if any(str(value.get('HostPort')) == str(PORT) for value in (values or [])):
                name = container.get('Name','').lstrip('/') or '<unnamed>'
                raise ValueError('Host port 18999 is already published by Docker container '+name+'; no existing container was modified')


def check_bind(address='0.0.0.0',port=PORT):
    try:
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as sock:
            sock.bind((address,port))
    except OSError as error:
        raise ValueError('Host port '+str(port)+' is occupied or not bindable (errno='+str(error.errno)+'); inspect: ss -ltnp; no existing process was modified') from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check-only',action='store_true')
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent
    for name in ['.env','docker-compose.yml']:
        if not (directory/name).is_file():
            raise DeploymentError('files','Missing '+name+'; extract the complete deployment ZIP including hidden files')
    compose = ['docker','compose','--env-file','.env','--project-name',PROJECT]
    def check_containers(stage):
        ids = command_output(['docker','ps','-aq'],directory,'docker-list').split()
        containers = command_json(['docker','inspect',*ids],directory,'docker-inspect') if ids else []
        try:
            validate_containers(containers)
            check_bind()
        except ValueError as error:
            raise DeploymentError(stage,str(error)) from error
    config = command_json(compose+['config','--format','json'],directory,'compose-config')
    try:
        validate_compose(config)
    except (ValueError,KeyError,TypeError) as error:
        raise DeploymentError('compose-validation',str(error)) from error
    check_containers('conflict-check')
    print('PREFLIGHT PASS project='+PROJECT+' host_port=18999 container_port=8787 isolated_data=PASS')
    if args.check_only:
        return
    # Keep build output visible: registry, network and compilation failures are not preflight failures.
    result = subprocess.run(compose+['build','--pull=false',SERVICE],cwd=directory)
    if result.returncode:
        raise DeploymentError('build','Image build failed; see Docker output above. Existing services were not stopped or removed',result.returncode)
    # Check again after build: another project may have claimed the port meanwhile.
    check_containers('post-build-conflict-check')
    result = subprocess.run(compose+['up','-d','--no-deps',SERVICE],cwd=directory)
    if result.returncode:
        raise DeploymentError('start','New project startup failed; inspect Docker output and this project logs',result.returncode)
    print('STARTED '+PROJECT+' http://192.168.9.22:18999')


def cli():
    try:
        main()
    except DeploymentError as error:
        print('DEPLOY FAILED ['+error.stage+']: '+redact(str(error),Path(__file__).resolve().parent),file=sys.stderr)
        return error.code if 0 < error.code < 126 else 1
    except (ValueError,OSError,subprocess.SubprocessError) as error:
        print('DEPLOY FAILED [runtime]: '+redact(str(error),Path(__file__).resolve().parent),file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(cli())
