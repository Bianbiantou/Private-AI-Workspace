"""Fetch pinned, pure-Python wheels as data. Never install them on the host."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import urllib.request

root = Path(__file__).resolve().parents[1]
os.umask(0o077)
dest = root / 'runtime' / 'paw-wheels'
dest.mkdir(mode=0o700, parents=True, exist_ok=True)
for item in json.loads((root / 'scripts' / 'worker-wheels.json').read_text('utf-8')):
    target = dest / (item['name'] + '.whl')
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == item['sha256']:
        print(item['name'], 'cached, verified')
        continue
    if not item['url'].startswith('https://files.pythonhosted.org/packages/'):
        raise ValueError('Unexpected package source')
    with urllib.request.urlopen(item['url'], timeout=45) as response:
        payload = response.read(2 * 1024 * 1024)
    if hashlib.sha256(payload).hexdigest() != item['sha256']:
        raise ValueError('Unexpected package hash for ' + item['name'])
    with tempfile.NamedTemporaryFile(dir=dest, delete=False) as handle:
        handle.write(payload)
    os.replace(handle.name, target)
    print(item['name'], 'verified')
