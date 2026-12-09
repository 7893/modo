"""Minimal pooled MySQL connection helper for MODO local ingest and maintenance."""
from __future__ import annotations

import os
from contextlib import contextmanager
from typing import Iterator

import pymysql
from dbutils.pooled_db import PooledDB

_pool: PooledDB | None = None


def get_db_config() -> dict:
    """Read MySQL connection settings from environment variables."""
    host = os.getenv("MYSQL_HOST", "").strip()
    user = os.getenv("MYSQL_USER", "").strip()
    password = os.getenv("MYSQL_PASSWORD", "")
    database = os.getenv("MYSQL_DATABASE", "modo_db").strip() or "modo_db"
    port = int(os.getenv("MYSQL_PORT", "3306"))
    ssl_ca = os.getenv("MYSQL_SSL_CA", "").strip()
    if not host or not user or not password:
        raise RuntimeError(
            "Missing required MySQL settings: MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD"
        )
    cfg = {
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "database": database,
    }
    if ssl_ca:
        cfg["ssl"] = {"ca": ssl_ca}
    return cfg


def get_pool() -> PooledDB:
    """Return a lazily initialized process-local MySQL connection pool."""
    global _pool
    if _pool is not None:
        return _pool
    cfg = get_db_config()
    kwargs = {
        "host": cfg["host"],
        "port": cfg["port"],
        "user": cfg["user"],
        "password": cfg["password"],
        "database": cfg["database"],
        "cursorclass": pymysql.cursors.DictCursor,
        "connect_timeout": 5,
        "read_timeout": 15,
        "write_timeout": 15,
        "init_command": "SET time_zone = '+00:00'",
        "autocommit": True,
    }
    if "ssl" in cfg:
        kwargs["ssl"] = cfg["ssl"]
    _pool = PooledDB(
        creator=pymysql,
        maxconnections=6,
        mincached=1,
        maxcached=3,
        blocking=True,
        **kwargs,
    )
    return _pool


@contextmanager
def db_connection() -> Iterator[pymysql.Connection]:
    """Yield a pooled connection and always return it to the pool."""
    conn = get_pool().connection()
    try:
        yield conn
    finally:
        conn.close()


def direct_connection(read_timeout: int = 300) -> pymysql.Connection:
    """Create a dedicated connection for long-running maintenance jobs."""
    cfg = get_db_config()
    kwargs = {
        "host": cfg["host"],
        "port": cfg["port"],
        "user": cfg["user"],
        "password": cfg["password"],
        "database": cfg["database"],
        "cursorclass": pymysql.cursors.DictCursor,
        "connect_timeout": 10,
        "read_timeout": read_timeout,
        "write_timeout": read_timeout,
        "init_command": "SET time_zone = '+00:00'",
        "autocommit": True,
    }
    if "ssl" in cfg:
        kwargs["ssl"] = cfg["ssl"]
    return pymysql.connect(**kwargs)
