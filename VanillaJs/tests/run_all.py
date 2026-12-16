"""Runs every test script in this folder, each in its own process (each builds its own throwaway database), and
reports which passed. From VanillaJs/:  venv/Scripts/python tests/run_all.py   (venv/bin/python on the Pi)

The scripts are plain Python: each runs its scenarios top to bottom and stops at the first failed assert, printing
"ALL PASSED" when every one held. Pass script names to run only those (e.g. run_all.py test_providers).
"""

import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def main(selected):
    scripts = sorted(f for f in os.listdir(HERE) if f.startswith("test_") and f.endswith(".py"))
    if selected:
        scripts = [s for s in scripts if s.removesuffix(".py") in {n.removesuffix(".py") for n in selected}]
    failed = []
    for script in scripts:
        started = time.monotonic()
        result = subprocess.run([sys.executable, os.path.join(HERE, script)], cwd=ROOT, capture_output=True,
                                text=True, timeout=600)
        took = time.monotonic() - started
        passed = result.returncode == 0 and "ALL PASSED" in result.stdout
        print(f"{'ok  ' if passed else 'FAIL'} {script} ({took:.1f}s)")
        if not passed:
            failed.append(script)
            print("\n".join("    " + line for line in (result.stdout + result.stderr).strip().splitlines()[-25:]))
    print(f"\n{len(scripts) - len(failed)} of {len(scripts)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
