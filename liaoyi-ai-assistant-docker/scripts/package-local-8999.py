#!/usr/bin/env python3
"""Compatibility command: generate the sole universal service ZIP; configure ports in .env."""
import subprocess
import sys
from pathlib import Path
subprocess.run([sys.executable,str(Path(__file__).with_name("package-server.py")),*sys.argv[1:]],check=True)
