#!/usr/bin/env python3
"""Exercise the production dylib in two independent, real AppKit processes."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

parser = argparse.ArgumentParser()
parser.add_argument('--source', type=Path)
parser.add_argument('--output', type=Path)
args = parser.parse_args()
repo = Path(__file__).resolve().parents[2]
source = args.source or repo / 'src-tauri/resources/ShardXDockBadge.m'
root = args.output or Path(tempfile.mkdtemp(prefix='shardx-native-unread-'))
root.mkdir(parents=True, exist_ok=True)
lib = root / 'BrowserUnread.dylib'
host = root / 'UnreadHost'
subprocess.run(['clang', '-dynamiclib', '-fobjc-arc', '-framework', 'AppKit', '-framework', 'Foundation', str(source), '-o', str(lib)], check=True)
subprocess.run(['codesign', '--force', '--sign', '-', str(lib)], check=True, capture_output=True)
subprocess.run(['clang', '-fobjc-arc', '-framework', 'AppKit', str(repo / 'scripts/tests/native-unread-host.m'), '-o', str(host)], check=True)
processes = []

def publish(path, count, generation):
    pending = path.with_suffix('.pending')
    pending.write_text(f'{count} {generation}\n')
    pending.replace(path)

def read(path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, ValueError):
        return {}

def wait_for(predicate, description, timeout=5):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return
        time.sleep(.04)
    raise AssertionError(description)

try:
    states = [root / f'{name}.state' for name in ('first', 'second')]
    outputs = [root / f'{name}.observed' for name in ('first', 'second')]
    for state, output in zip(states, outputs):
        publish(state, 0, 0)
        env = {**os.environ, 'DYLD_INSERT_LIBRARIES': str(lib), 'SHARDX_BROWSER_UNREAD_STATE': str(state)}
        processes.append(subprocess.Popen([str(host), str(output)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    publish(states[0], 3, 1)
    publish(states[1], 8, 1)
    for output, count, process in zip(outputs, (3, 8), processes):
        wait_for(lambda: read(output).get('badge') == str(count), f'own-process badge {count} did not appear')
        assert read(output)['pid'] == process.pid
    # Wait for the intentional initial blink to finish. A heartbeat must not
    # restart blinking or cancel another profile's count.
    time.sleep(1.8)
    publish(states[0], 3, 1)
    for _ in range(8):
        assert read(outputs[0]).get('badge') == '3', 'heartbeat restarted pulse'
        assert read(outputs[1]).get('badge') == '8', 'cross-profile overwrite'
        time.sleep(.12)
    publish(states[0], 4, 2)
    wait_for(lambda: read(outputs[0]).get('badge') == '', 'increase did not blink')
    wait_for(lambda: read(outputs[0]).get('badge') == '4', 'blink did not restore number')
    publish(states[0], 0, 2)
    wait_for(lambda: read(outputs[0]).get('badge') == '', 'clear did not remove number')
    time.sleep(.5)
    assert read(outputs[1]).get('badge') == '8', 'clear affected another browser'
    for state, process in zip(states, processes):
        ack = Path(str(state) + '.status').read_text()
        assert f'pid={process.pid} ' in ack, 'native ack came from another process'
    print('PASS: own-process badge 3/8, isolation, increase blink, heartbeat, clear, PID acknowledgements')
except AssertionError as error:
    print(f'FAIL: {error}')
    sys.exit(1)
finally:
    for process in processes:
        process.terminate()
    for process in processes:
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
