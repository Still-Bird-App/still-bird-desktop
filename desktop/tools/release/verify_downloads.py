"""Check the downloads the tagged app pins before making it available to users."""
import gzip
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.request import Request, urlopen

from sync_desktop import AGENT


def fetch(key):
    return urlopen(Request(f'https://stillbird.app/{key}', headers=AGENT), timeout=300)


def verify_files(prefix, files, compressed=False):
    if not files:
        raise ValueError(f'Empty {prefix} manifest')
    for name, expected in files.items():
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*', name):
            raise ValueError(f'Invalid path in {prefix} manifest')
        key = f'{prefix}/{name}' + ('.gz' if compressed else '')
        with fetch(key) as response:
            # The app checks the uncompressed ONNX bytes, independent of gzip settings.
            stream = gzip.GzipFile(fileobj=response) if compressed else response
            size = 0
            digest = hashlib.sha256()
            while chunk := stream.read(1024 * 1024):
                size += len(chunk)
                digest.update(chunk)
            if size != expected['bytes'] or digest.hexdigest() != expected['sha256']:
                raise ValueError(f'Size or SHA-256 mismatch: {key}')
    print(f'Verified {len(files)} files under {prefix}/.')


def manifest_files(groups):
    files = {}
    for group in groups:
        if not group['files']:
            raise ValueError('Empty file list')
        for item in group['files']:
            name = f"{group['version']}/{item['name']}"
            if name in files:
                raise ValueError(f'Duplicate download: {name}')
            files[name] = item
    return files


def verify(directory):
    packs = json.loads((directory / 'region-packs.json').read_bytes())
    models = json.loads((directory / 'bird-models.json').read_bytes())
    verify_files('bird-regions', manifest_files(packs))
    verify_files('bird-models', manifest_files([models]), compressed=True)


if __name__ == '__main__':
    verify(Path(sys.argv[1]))
