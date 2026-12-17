"""生产机固定安装的发布入口。压缩包中的代码只由原 systemd 服务以普通用户运行。"""
import fcntl
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.request import Request, urlopen

ROOT = Path('/opt/quicker-web-sync')
DATA = Path('/var/lib/quicker-web-sync')
UNIT = 'quicker-web-sync.service'
LIMIT = 12 * 1024 * 1024
FILE = re.compile(
    r'LICENSE|package\.json|version\.json|[a-z-]+\.mjs|agent/module-search\.mjs|'
    r'public/[a-z0-9-]+\.js|public/assets/[\w-]+\.(?:json|txt)|'
    r'public/dist/(?:index\.html|[\w-]+-[a-f0-9]{8,16}\.(?:js|css|json|woff2))', re.ASCII)
REQUIRED = ('server.mjs', 'public/dist/index.html', 'public/agent-worker.js',
            'public/alinko-callback.js', 'public/i18n.js', 'public/assets.js', 'public/assets/step-catalog.json')


def extract(archive, stage, sha):
    # 不接受权限、属主、设备、链接或包内启动脚本。文件名只能落在工作台运行目录。
    remaining = 48 * 1024 * 1024
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r|gz') as bundle:
        for count, member in enumerate(bundle, 1):
            if (count > 512 or not FILE.fullmatch(member.name) or not member.isfile()
                    or member.issparse() or not 0 < member.size <= remaining):
                raise ValueError('unexpected release entry')
            remaining -= member.size
            dest = stage / member.name
            dest.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            with bundle.extractfile(member) as source, dest.open('xb') as target:
                shutil.copyfileobj(source, target)
            if dest.stat().st_size != member.size:
                raise ValueError('truncated release')
    if json.loads((stage / 'version.json').read_bytes()) != {'commit': sha}:
        raise ValueError('release identity mismatch')
    if not all((stage / name).is_file() for name in REQUIRED):
        raise ValueError('incomplete release')
    index = (stage / 'public/dist/index.html').read_text()
    if not re.search(r'src="/dist/app-[a-f0-9]+\.js"', index):
        raise ValueError('missing React entry')
    for name in re.findall(r'(?:href|src)="(/dist/[^"]+)"', index):
        file = 'public' + name
        if not FILE.fullmatch(file) or not (stage / file).is_file():
            raise ValueError('incomplete web assets')


def inherit_assets(live, stage):
    # 已打开的页面可能在切换后首次加载编辑器。只继承上一版自己的分块，避免逐版累积。
    dist = stage / 'public/dist'
    old = live / 'public/dist'
    manifest = '.own-assets.json'
    own = sorted(path.name for path in dist.iterdir() if path.name != 'index.html')
    (stage / manifest).write_text(json.dumps(own))
    old_manifest = live / manifest
    names = json.loads(old_manifest.read_bytes()) if old_manifest.is_file() else [p.name for p in old.iterdir()]
    for name in names:
        if name == 'index.html' or not FILE.fullmatch('public/dist/' + name):
            continue
        src, dst = old / name, dist / name
        if not dst.exists() and src.is_file() and not src.is_symlink():
            os.link(src, dst)
    # 原站点图标映射引用非指纹 PNG。保留现有公开图标供旧标签页使用。
    for folder in ('Var', 'Steps'):
        source = live / 'public/assets' / folder
        if source.is_dir() and not source.is_symlink():
            target = stage / 'public/assets' / folder
            target.mkdir()
            for icon in source.glob('*.png'):
                if icon.is_file() and not icon.is_symlink():
                    os.link(icon, target / icon.name)


def switch(release):
    link = ROOT / ('.next-' + str(os.getpid()))
    link.symlink_to(release)
    link.replace(ROOT / 'current')
    subprocess.run(['/usr/bin/systemctl', 'restart', UNIT], check=True, timeout=60,
                   env={'PATH': '/usr/bin:/bin'}, stdout=sys.stderr)


def check(sha):
    def get(path):
        request = Request('http://127.0.0.1:15088' + path, headers={'Host': 'quicker.alinko.cc'})
        with urlopen(request, timeout=3) as response:
            return response.read()
    for _ in range(25):
        try:
            if sha and json.loads(get('/version.json')).get('commit') != sha:
                raise ValueError('wrong version')
            if b'id="agent-prompt"' not in get('/'):
                raise ValueError('invalid homepage')
            if json.loads(get('/api/session')).get('user') is not None:
                raise ValueError('unexpected session')
            return
        except (OSError, ValueError):
            time.sleep(0.4)
    raise RuntimeError('health check failed')


def publish(archive, previous, sha):
    parent = ROOT / 'releases'
    live = (ROOT / 'current').resolve(strict=True)
    if live.parent != parent or not (live / '.data').is_symlink() or (live / '.data').readlink() != DATA:
        raise ValueError('unexpected live directory')
    version = live / 'version.json'
    current = json.loads(version.read_bytes())['commit'] if version.exists() else 'bootstrap'
    if previous != current or sha == current:
        raise ValueError('active version changed')
    with tempfile.TemporaryDirectory(dir=parent, prefix='.staging-') as scratch:
        stage = Path(scratch) / 'app'
        stage.mkdir()
        extract(archive, stage, sha)
        inherit_assets(live, stage)
        (stage / '.data').symlink_to(DATA)
        release = parent / ('ci-' + sha + '-' + str(time.time_ns()))
        stage.rename(release)
    try:
        switch(release)
        check(sha)
    except Exception:
        switch(live)
        check(None if current == 'bootstrap' else current)
        raise
    print(json.dumps({'commit': sha}))


def main():
    os.umask(0o022)
    sys.path.insert(0, str(ROOT / 'ci'))
    from identity import authenticate
    stream = sys.stdin.buffer
    token = stream.readline(16384).decode('ascii').strip()
    previous = stream.readline(64).decode('ascii').strip()
    archive = stream.read(LIMIT + 1)
    if not 0 < len(archive) <= LIMIT:
        raise ValueError('invalid release length')
    sha = authenticate(token, previous, archive)
    with (ROOT / 'ci/deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        publish(archive, previous, sha)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Deployment rejected:', type(error).__name__, file=sys.stderr)
        sys.exit(1)
