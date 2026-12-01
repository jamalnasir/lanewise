"""File storage for labels and documents.

FILES_BUCKET set   -> Amazon S3 (or LocalStack via S3_ENDPOINT_URL), server-side encrypted.
FILES_BUCKET empty -> a local folder (FILES_LOCAL_DIR), for development and tests.

Keys always start with the company's tenant id, and files are served through the API
(which checks the caller's workspace), never through public URLs.
"""

import asyncio
from pathlib import Path
from typing import Protocol

from app.core.config import get_settings


class FileStorage(Protocol):
    async def put(self, key: str, data: bytes, content_type: str) -> None: ...

    async def get(self, key: str) -> bytes: ...


class LocalStorage:
    def __init__(self, root: str) -> None:
        self.root = Path(root).resolve()

    def _path(self, key: str) -> Path:
        path = (self.root / key).resolve()
        if self.root not in path.parents:
            raise ValueError("invalid storage key")
        return path

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(path.write_bytes, data)

    async def get(self, key: str) -> bytes:
        return await asyncio.to_thread(self._path(key).read_bytes)


class S3Storage:
    def __init__(self, bucket: str, endpoint_url: str = "") -> None:
        import boto3

        self.bucket = bucket
        self.client = boto3.client("s3", endpoint_url=endpoint_url or None)

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        await asyncio.to_thread(
            self.client.put_object,
            Bucket=self.bucket,
            Key=key,
            Body=data,
            ContentType=content_type,
            ServerSideEncryption="AES256",
        )

    async def get(self, key: str) -> bytes:
        obj = await asyncio.to_thread(self.client.get_object, Bucket=self.bucket, Key=key)
        return await asyncio.to_thread(obj["Body"].read)


def get_storage() -> FileStorage:
    s = get_settings()
    if s.files_bucket:
        return S3Storage(s.files_bucket, s.s3_endpoint_url)
    return LocalStorage(s.files_local_dir)
