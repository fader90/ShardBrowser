#!/usr/bin/env python3
"""Start only this isolated new project; reject existing containers/occupied ports."""
import argparse
import json
from pathlib import Path
import socket
import subprocess

PROJECT = 'niuniu-lan-192-168-9-22-18999'
SERVICE = 'niuniu-lan-18999'
PORT = 18999
DATA = '/app/'+PROJECT+'/data'
SNAPSHOTS = '/app/'+PROJECT+'/snapshots'


def validate_compose(config):
    if config.get('name') != PROJECT or set(config.get('services',{})) != {SERVICE}:
        raise ValueError('Compose project or service identity differs from the isolated release')
    service = config['services'][SERVICE]
    if service.get('container_name') != PROJECT:
        raise ValueError('Container name differs from the isolated release')
    ports = service.get('ports',[])
    if len(ports) != 1 or str(ports[0].get('published')) != str(PORT) or int(ports[0]['target']) != 8787:
        raise ValueError('Host/container port mapping must be 18999:8787')
    mounts = {entry.get('target'):entry for entry in service.get('volumes',[])}
    for target, expected in [('/data',DATA),('/snapshots',SNAPSHOTS)]:
        entry = mounts.get(target,{})
        if entry.get('type') != 'bind' or entry.get('source') != expected:
            raise ValueError('Dedicated bind mount required for '+target)
    return service


def validate_containers(containers):
    for container in containers:
        if container.get('Name','').lstrip('/') == PROJECT:
            raise ValueError('Container name already exists; no existing container was modified')
        if not container.get('State',{}).get('Running'):
            continue
        for values in container.get('NetworkSettings',{}).get('Ports',{}).values():
            if any(str(value.get('HostPort')) == str(PORT) for value in (values or [])):
                raise ValueError('Host port 18999 is already published by Docker; no existing container was modified')


def check_bind(address='0.0.0.0',port=PORT):
    try:
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as sock:
            sock.bind((address,port))
    except OSError as error:
        raise ValueError('Host port is occupied or not bindable; no existing process was modified') from error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check-only',action='store_true')
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent
    compose = ['docker','compose','--env-file','.env','--project-name',PROJECT]
    def output(command):
        return subprocess.check_output(command,cwd=directory,text=True,stderr=subprocess.PIPE)
    config = json.loads(output(compose+['config','--format','json']))
    validate_compose(config)
    ids = output(['docker','ps','-aq']).split()
    containers = json.loads(output(['docker','inspect',*ids])) if ids else []
    validate_containers(containers)
    check_bind()
    print('PREFLIGHT PASS project='+PROJECT+' host_port=18999 container_port=8787 isolated_data=PASS')
    if args.check_only:
        return
    subprocess.run(compose+['build','--pull=false',SERVICE],cwd=directory,check=True)
    # Check again after build: another project may have claimed the port meanwhile.
    ids = output(['docker','ps','-aq']).split()
    validate_containers(json.loads(output(['docker','inspect',*ids])) if ids else [])
    check_bind()
    subprocess.run(compose+['up','-d','--no-deps',SERVICE],cwd=directory,check=True)
    print('STARTED '+PROJECT+' http://192.168.9.22:18999')


if __name__ == '__main__':
    try:
        main()
    except (ValueError,OSError,subprocess.SubprocessError):
        raise SystemExit('PREFLIGHT FAILED: check container identity, port 18999, dedicated mounts, and Docker availability; no existing service was stopped or removed')
