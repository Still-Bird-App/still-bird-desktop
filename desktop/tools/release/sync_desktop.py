"""Promote verified GitHub assets through R2, committing current.json last."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.request import Request, urlopen

PREFIX = 'updates/electron/'
CURRENT = PREFIX + 'current.json'
PART_SIZE = 32 * 1024 * 1024
# Cloudflare's browser integrity check answers Python's default User-Agent with 403 (error 1010).
AGENT = {'User-Agent': 'StillBirdingReleasePromoter/1.0'}


def semver(value):
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', value):
        raise ValueError(f'Invalid stable version {value!r}')
    return tuple(map(int, value.split('.')))


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True) + '\n').encode()


class R2:
    def __init__(self, client, bucket):
        self.client = client
        self.bucket = bucket

    def read_current(self):
        try:
            obj = self.client.get_object(Bucket=self.bucket, Key=CURRENT)
        except self.client.exceptions.NoSuchKey:
            return None, None
        return json.loads(obj['Body'].read()), obj['ETag']

    def verify_object(self, key, checksum):
        obj = self.client.get_object(Bucket=self.bucket, Key=key)
        digest = hashlib.sha256()
        try:
            for chunk in obj['Body'].iter_chunks(chunk_size=1024 * 1024):
                digest.update(chunk)
        finally:
            obj['Body'].close()
        if digest.hexdigest() != checksum:
            raise ValueError(f'R2 SHA-256 mismatch: {key}')

    def promote(self, pointer, etag):
        condition = {'IfMatch': etag} if etag else {'IfNoneMatch': '*'}
        self.client.put_object(Bucket=self.bucket, Key=CURRENT, Body=json_bytes(pointer),
                               CacheControl='no-store', ContentType='application/json', **condition)

    def stage(self, key, file, size):
        params = dict(Bucket=self.bucket, Key=key)
        try:
            existing = self.client.head_object(**params)
        except self.client.exceptions.ClientError as error:
            if error.response['ResponseMetadata']['HTTPStatusCode'] != 404:
                raise
        else:
            if existing['ContentLength'] != size:
                raise ValueError(f'Existing object size differs: {key}')
            return  # The caller verifies the stored and publicly served bytes.

        with file.open('rb') as body:
            if size <= PART_SIZE:
                self.client.put_object(**params, Body=body, IfNoneMatch='*')
                return
            upload = self.client.create_multipart_upload(**params)
            params['UploadId'] = upload['UploadId']
            parts = []
            try:
                while chunk := body.read(PART_SIZE):
                    number = len(parts) + 1
                    part = self.client.upload_part(**params, PartNumber=number, Body=chunk)
                    parts.append({'PartNumber': number, 'ETag': part['ETag']})
                self.client.complete_multipart_upload(**params, MultipartUpload={'Parts': parts}, IfNoneMatch='*')
            except Exception:
                self.client.abort_multipart_upload(**params)
                raise


def verify_public(origin, key, size, checksum):
    url = f'{origin}/{key}'
    with urlopen(Request(url, method='HEAD', headers=AGENT), timeout=90) as response:
        if response.status != 200 or int(response.headers['Content-Length']) != size:
            raise ValueError(f'HEAD mismatch: {key}')
    with urlopen(Request(url, headers={**AGENT, 'Range': 'bytes=0-0'}), timeout=90) as response:
        first = response.read(2)
        if (response.status != 206 or response.headers['Content-Range'] != f'bytes 0-0/{size}'
                or len(first) != 1):
            raise ValueError(f'Range mismatch: {key}')
    with urlopen(Request(url, headers=AGENT), timeout=90) as response:
        digest = hashlib.sha256()
        received = 0
        while chunk := response.read(1024 * 1024):
            if received == 0 and chunk[:1] != first:
                raise ValueError(f'Range mismatch: {key}')
            digest.update(chunk)
            received += len(chunk)
        if response.status != 200 or received != size or digest.hexdigest() != checksum:
            raise ValueError(f'Public SHA-256 mismatch: {key}')


def sync(directory, notes, store, verify, rollback_from=None):
    # CI verifies the inventory against the published tag, builder manifests and downloaded bytes.
    inventory_path = directory / 'release-files.json'
    inventory = json.loads(inventory_path.read_bytes())
    if not notes.strip():
        raise ValueError('Release notes are required')
    version = inventory['version']
    target = semver(version)
    current, etag = store.read_current()
    active = current['version'] if current else None
    highest = current['highestVersion'] if current else version
    if rollback_from:
        if active != rollback_from or target >= semver(active):
            raise ValueError('Rollback requires the expected active version and a lower target')
    elif current and active != version and target <= semver(highest):
        raise ValueError('Release must exceed the highest promoted version')
    archive = f'{PREFIX}releases/{version}/'
    artifacts = []

    def stage(key, path, size, checksum):
        if not rollback_from:
            store.stage(key, path, size)
        store.verify_object(key, checksum)
        verify(key, size, checksum)

    for entry in inventory['files']:
        name = entry['name']
        key = (archive if name in ('latest-mac.yml', 'latest.yml') else PREFIX) + name
        stage(key, directory / name, entry['size'], entry['sha256'])
        if name.endswith(('.dmg', '.zip', '.exe')):
            artifacts.append(dict(kind=name.split('.')[-1], filename=name, url='/' + key,
                                  bytes=entry['size'], sha256=entry['sha256']))
    metadata = dict(version=version, commit=inventory['commit'], notes=notes,
                    minimumSystemVersion=inventory['minimumSystemVersion'], artifacts=artifacts)
    metadata_path = directory / 'desktop-release.json'
    metadata_path.write_bytes(json_bytes(metadata))
    for path in [inventory_path, metadata_path]:
        data = path.read_bytes()
        stage(archive + path.name, path, len(data), hashlib.sha256(data).hexdigest())
    pointer = {'version': version, 'highestVersion': max(highest, version, key=semver)}
    if pointer != current:
        store.promote(pointer, etag)


def main():
    import boto3
    from botocore.config import Config

    parser = argparse.ArgumentParser()
    parser.add_argument('directory', type=Path)
    parser.add_argument('notes_file', type=Path)
    parser.add_argument('--rollback-from')
    args = parser.parse_args()
    bucket = os.environ['R2_BUCKET']
    account = os.environ['R2_ACCOUNT_ID']
    if not re.fullmatch('[a-f0-9]{32}', account):
        raise ValueError('Invalid R2_ACCOUNT_ID')
    client = boto3.client('s3', region_name='auto',
                          endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                          config=Config(request_checksum_calculation='when_required',
                                        response_checksum_validation='when_required'))
    sync(args.directory, args.notes_file.read_text().strip(), R2(client, bucket),
         lambda *args: verify_public('https://stillbird.app', *args), args.rollback_from)


if __name__ == '__main__':
    main()
