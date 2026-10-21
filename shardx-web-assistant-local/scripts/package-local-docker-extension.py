#!/usr/bin/env python3
"""Compatibility command: generate the sole unified extension package."""
import subprocess
import sys
from pathlib import Path
subprocess.run([sys.executable,str(Path(__file__).with_name("package-extension.py")),*sys.argv[1:]],check=True)
