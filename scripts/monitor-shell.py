"""Sample the devkit compositor only. DRM may expose several FDs per client."""
import os
import configparser
import sys
import time
from pathlib import Path


def mode():
    config = configparser.ConfigParser(interpolation=None, strict=False)
    config.read(Path(os.environ['XDG_CONFIG_HOME']) / 'glib-2.0/settings/keyfile')
    section = 'org/gnome/shell/extensions/blur-my-shell'
    variant = config.get(section, 'dynamic-kawase-mode', fallback='asymmetric').strip("'")
    if not config.getboolean(section, 'dynamic-kawase-limit', fallback=True):
        return f'{variant} unlimited'
    capture = config.getboolean(section, 'dynamic-kawase-capture', fallback=True)
    cache = config.getboolean(section, 'dynamic-kawase-cache', fallback=True)
    partial = capture and cache and config.getboolean(section, 'dynamic-kawase-damage', fallback=True)
    return f'{variant} 30fps capture={capture} cache={cache} partial={partial}'


def render_ns(proc):
    clients = {}
    for fd in (proc / 'fdinfo').iterdir():
        try:
            fields = dict(line.split(':', 1) for line in fd.read_text().splitlines() if ':' in line)
        except OSError:
            continue
        if 'drm-client-id' in fields and 'drm-engine-render' in fields:
            key = fields.get('drm-pdev'), fields['drm-client-id']
            clients[key] = int(fields['drm-engine-render'].split()[0])
    return clients


def sample(proc):
    fields = (proc / 'stat').read_text().rsplit(')', 1)[1].split()
    cpu = (int(fields[11]) + int(fields[12])) / os.sysconf('SC_CLK_TCK')
    return time.monotonic(), cpu, render_ns(proc)


def monitor(proc):
    previous = mode()
    start, cpu, gpu = sample(proc)
    while True:
        time.sleep(5)
        end, next_cpu, next_gpu = sample(proc)
        seconds = end - start
        render = 'N/A'
        if gpu and gpu.keys() == next_gpu.keys():
            delta = sum(next_gpu[k] - gpu[k] for k in gpu)
            if delta >= 0:
                render = f'{delta / 1e6 / seconds:.1f} ms/s'
        current = mode()
        label = current if previous == current else 'transition'
        print(f'BMS-Kawase Shell {label} CPU={(next_cpu - cpu) * 100 / seconds:.1f}% GPU render={render}')
        previous = current
        start, cpu, gpu = end, next_cpu, next_gpu


if __name__ == '__main__':
    try:
        monitor(Path('/proc') / str(int(sys.argv[1])))
    except FileNotFoundError:
        pass  # Shell exited.
