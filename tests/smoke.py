"""Exercise an extracted package with real Node, flock, Kestrel and Linux sockets."""
import argparse
import concurrent.futures
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import time
import zipfile

HERE = Path(__file__).resolve().parent
HOST = "app.example.test"


def wait_until(check, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if result := check():
            return result
        time.sleep(0.1)
    raise AssertionError("Timed out waiting for " + check.__name__)


def request(path, url="/", headers=None, body=None):
    connection = http.client.HTTPConnection(HOST, timeout=10)
    connection.sock = socket.socket(socket.AF_UNIX)
    connection.sock.settimeout(32)
    connection.sock.connect(str(path))
    try:
        connection.request("POST" if body else "GET", url, body, headers or {})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def threads(pid):
    return len(list(Path(f"/proc/{pid}/task").iterdir()))


def backend_pids(root):
    result = []
    for process in Path("/proc").glob("[0-9]*"):
        try:
            if ((process / "comm").read_text().strip() == "dotnet"
                    and os.readlink(process / "cwd") == str(root)):
                result.append(int(process.name))
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
    return result


def run(options):
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        with zipfile.ZipFile(options.archive) as package:
            assert package.read("app.js") == (HERE.parent / "src/build/app.js").read_bytes()
            assert "appsettings.Development.json" not in package.namelist()
            package.extractall(root)
        env = dict(os.environ, AllowedHosts=HOST, NODE_OPTIONS="--v8-pool-size=1",
                   UV_THREADPOOL_SIZE="1", HOME=temp)
        workers = []
        paths = [root / f"worker-{i}.sock" for i in range(3)]
        try:
            for path in paths:
                workers.append(subprocess.Popen(
                    ["node", HERE / "lsnode.js", root / "app.js"], cwd=root,
                    env=dict(env, LSNODE_SOCKET=str(path))))
            wait_until(lambda: all(path.is_socket() for path in paths))
            route = options.route or "/"
            start = time.monotonic()
            for path in paths:
                status, _ = request(path, route)
                assert status == 200, status
            print("Startup seconds", round(time.monotonic() - start, 2))
            pid, = backend_pids(root)
            assert (root / "tmp/cpanel").stat().st_mode & 0o777 == 0o700
            assert request(paths[0], route, {"Host": "invalid.example"})[0] == 400
            assert request(paths[0], "/.cpanel/worker", {"X-CPanel-Worker": "1"})[0] == 404
            for asset in options.asset:
                assert request(paths[0], asset)[0] == 200
            if options.route is None:
                status, payload = request(paths[0], headers={"X-CPanel-Client": "203.0.113.1",
                    "Forwarded": "proto=http", "X-Forwarded-Proto": "http"})
                info = json.loads(payload)
                assert status == 200 and info["scheme"] == "https" and info["client"] is None
                assert info["process"] == pid and info["cpus"] == 1
                assert all(not name.lower().startswith(("forwarded", "x-cpanel-", "x-forwarded-"))
                           for name in info["headers"])
                assert request(paths[0], "/info.txt")[1].strip() == b"static asset"
                data = os.urandom(65536)
                assert request(paths[0], "/echo", body=data) == (200, data)
                print("Max workers", info["workers"])
            print("Node NLWP", [threads(p.pid) for p in workers], "dotnet NLWP", threads(pid))
            peak = threads(pid)
            with concurrent.futures.ThreadPoolExecutor(12) as pool:
                tasks = [pool.submit(request, paths[i % 3], options.load_route)
                         for i in range(96)]
                while not all(task.done() for task in tasks):
                    peak = max(peak, threads(pid))
                    time.sleep(0.01)
                assert all(task.result()[0] == 200 for task in tasks)
            print("96 requests passed, dotnet peak NLWP", peak)
            assert backend_pids(root) == [pid]
            if options.route is None:
                os.kill(pid, signal.SIGKILL)
                wait_until(lambda: any(p != pid for p in backend_pids(root)))
                for path in paths:
                    assert request(path)[0] == 200
                pid, = backend_pids(root)
                print("Backend recovery passed.")
            workers[0].kill()
            workers[0].wait(timeout=5)
            assert request(paths[1], route)[0] == 200 and backend_pids(root) == [pid]
            workers[1].terminate()
            workers[1].wait(timeout=6)
            (root / "tmp/restart.txt").touch()
            workers[2].wait(timeout=6)
            wait_until(lambda: not backend_pids(root))
            print("Shared backend and last-worker shutdown passed.")
            if options.maintenance_command:
                command = options.maintenance_command
                env["MaintenanceCommands"] = command
                subprocess.run(["node", "app.js", command], cwd=root, env=env, check=True)
                env["MaintenanceCommands"] = ""
                assert subprocess.run(["node", "app.js", command], cwd=root, env=env).returncode != 0
        finally:
            for process in workers:
                if process.poll() is None:
                    process.kill()
                    process.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("archive", type=Path, help="Published ZIP archive")
    parser.add_argument("--route", help="GET path returning HTTP 200 for a custom application")
    parser.add_argument("--load-route", help="GET path for concurrent requests (defaults to --route)")
    parser.add_argument("--asset", action="append", default=[], help="Static asset path to check, repeatable")
    parser.add_argument("--maintenance-command", help="Application flag to test after shutdown, e.g. --maintenance-command=--check")
    options = parser.parse_args()
    if options.load_route is None:
        options.load_route = options.route or "/async"
    run(options)
