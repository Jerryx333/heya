#!/usr/bin/env python3
# 用途：同步 Heya 的模型选择到实际 aiw 执行端，并保留其他配置。
# 运行：python3 scripts/sync-seat-model.py --config PATH [--remote-host HOST]；stdin 为 name/model/allowed JSON。
# 依赖：Python 3；远端需免交互 SSH。只传模型配置，不传账号、凭据或任务。
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


def selected(seat):
    return {key: seat[key] for key in ('model', 'models') if key in seat}


def operation(path, request):
    path = path.expanduser().resolve(strict=True)
    with path.with_name('.heya-model.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        original = path.read_bytes()
        config = json.loads(original)
        seat = config['seats'][request['name']]
        before = selected(seat)
        if request['action'] == 'read':
            return before
        if before != request['expected']:
            raise RuntimeError('模型配置同时被修改')
        for key in ('model', 'models'):
            seat.pop(key, None)
        seat.update(request['value'])
        if before == request['value']:
            return before
        fd, temporary = tempfile.mkstemp(prefix='.heya-model-', dir=path.parent)
        try:
            with os.fdopen(fd, 'w') as stream:
                json.dump(config, stream, ensure_ascii=False, indent=2)
                stream.write('\n')
                stream.flush()
                os.fsync(stream.fileno())
            os.chmod(temporary, path.stat().st_mode & 0o777)
            # Detect non-cooperating writers too; never restore a whole stale file.
            if path.read_bytes() != original:
                raise RuntimeError('配置同时被修改')
            os.replace(temporary, path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
        return request['value']


def run(config, host, selection):
    name, model, allowed = selection['name'], selection['model'], selection['allowed']
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,31}', name) or not isinstance(allowed, list) or model not in allowed:
        raise RuntimeError('模型选择无效')
    if not all(isinstance(m, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}', m) for m in allowed):
        raise RuntimeError('模型白名单无效')

    def remote(request):
        # Script source, not secrets, goes over stdin. Payload is base64 data;
        # no user-controlled text is interpreted as a shell command.
        import base64
        source = Path(__file__).read_text().rsplit("if __name__ == '__main__':", 1)[0]
        payload = base64.b64encode(json.dumps(request).encode()).decode()
        source += "\nimport base64\nprint(json.dumps(operation(Path.home()/'.config/aiw/seats.local.json', json.loads(base64.b64decode('" + payload + "')))))\n"
        result = subprocess.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '--', host, 'python3 -'],
                                input=source, text=True, capture_output=True, timeout=6)
        if result.returncode:
            raise RuntimeError('执行端同步失败')
        return json.loads(result.stdout)

    read = {'action': 'read', 'name': name}
    local_before = operation(config, read)
    remote_before = remote(read) if host else None

    def value(before):
        # aiw's free_guard reads models ahead of model. Put the selected model
        # first and retain only explicitly allowed alternatives.
        result = {'model': model}
        if 'models' in before:
            result['models'] = [model] + [m for m in before['models'] if m != model and m in allowed]
        return result

    def change(before, after):
        return {'action': 'write', 'name': name, 'expected': before, 'value': after}

    remote_after = value(remote_before) if host else None
    if host:
        remote(change(remote_before, remote_after))
    try:
        operation(config, change(local_before, value(local_before)))
    except Exception:
        if host:
            remote(change(remote_after, remote_before))
        raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--remote-host')
    args = parser.parse_args()
    if args.remote_host and not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._@-]*', args.remote_host):
        raise RuntimeError('远端名称无效')
    run(args.config, args.remote_host, json.load(sys.stdin))
    print('模型设置已同步')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never echo config contents, subprocess output or raw exceptions.
        print('模型设置同步未确认，请检查执行端连接和配置', file=sys.stderr)
        sys.exit(1)
