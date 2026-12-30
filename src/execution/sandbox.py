# Executed by the system Python in isolated mode, never imported from a project.
# WSL and native Linux use exactly the same namespace and filesystem policy.
import ctypes as c
import errno
import os
import re
import subprocess
import sys


def require(condition):
    if not condition:
        sys.exit('Terminal sandbox is unavailable')


def socket_filter():
    # A network namespace alone does not isolate hypervisor sockets (WSL2).
    # Keep Unix and ordinary IP sockets inside the new namespaces only.
    lib = c.CDLL('libseccomp.so.2')
    lib.seccomp_init.restype = c.c_void_p
    ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
    require(ctx.value)

    class Comparison(c.Structure):
        _fields_ = [('arg', c.c_uint), ('op', c.c_uint),
                    ('a', c.c_uint64), ('b', c.c_uint64)]

    def deny(name, *conditions):
        nr = lib.seccomp_syscall_resolve_name(name)
        require(nr >= 0)
        args = (Comparison * len(conditions))(*conditions)
        require(lib.seccomp_rule_add_array(ctx, 0x50000 | errno.EPERM, nr,
                                           len(conditions), args) == 0)

    # Only AF_UNIX (1), AF_INET (2) and AF_INET6 (10). Mask to the kernel int.
    for family in range(3, 64):
        if family != 10:
            deny(b'socket', Comparison(0, 7, 0xffffffff, family))
    deny(b'io_uring_setup')
    fd = os.memfd_create('orbit-filter')
    require(lib.seccomp_export_bpf(ctx, fd) == 0)
    os.lseek(fd, 0, 0)
    os.set_inheritable(fd, True)
    return str(fd)


root, platform, network_mode, *command = sys.argv[1:]
require(network_mode in ('offline', 'net'))
share_net = network_mode == 'net'
if platform == 'win32':
    require('microsoft-standard-wsl2' in os.uname().release.lower())
    actual = subprocess.check_output(['/usr/bin/wslpath', '-w', '.'], text=True).strip()
    norm_wsl = lambda p: p.lower().replace('\\\\wsl$\\', '\\\\wsl.localhost\\', 1) if p.lower().startswith('\\\\wsl$\\') else p.lower()
    require(norm_wsl(actual) == norm_wsl(root))
else:
    require(os.getcwd() == root)
root = os.getcwd()
# Recursive binds must not bring in a second filesystem or a host IPC endpoint.
with open('/proc/self/mountinfo') as mounts:
    for line in mounts:
        target = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), line.split()[4])
        require(not target.startswith(root + '/'))

binary = '/usr/bin/bwrap'
info = os.stat(binary)
require(info.st_uid == 0 and not info.st_mode & 0o022)
args = [binary, '--unshare-all', '--unshare-user', '--disable-userns',
        '--die-with-parent', '--new-session', '--clearenv', '--cap-drop', 'ALL',
        '--seccomp', socket_filter()]
if share_net:
    args.append('--share-net')
for directory in ('/usr', '/bin', '/lib', '/lib64'):
    if os.path.exists(directory):
        args.extend(['--ro-bind', directory, directory])
if share_net:
    for entry in (
        '/etc/resolv.conf',
        '/etc/hosts',
        '/etc/nsswitch.conf',
        '/etc/gai.conf',
        '/etc/services',
        '/etc/protocols',
        '/etc/ssl/certs',
        '/etc/ssl/openssl.cnf',
        '/etc/ssl/cert.pem',
        '/etc/ca-certificates',
        '/etc/ca-certificates.conf',
        '/etc/pki/tls/certs',
        '/etc/pki/tls/cert.pem',
        '/etc/pki/ca-trust',
    ):
        if os.path.exists(entry):
            args.extend(['--ro-bind', entry, entry])
args.extend(['--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
             '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp',
             '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin',
             '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'GIT_TERMINAL_PROMPT', '0',
             '--setenv', 'GIT_LITERAL_PATHSPECS', '1', '--setenv', 'GIT_OPTIONAL_LOCKS', '0'])
if share_net:
    for var in (
        'HTTP_PROXY',
        'HTTPS_PROXY',
        'ALL_PROXY',
        'NO_PROXY',
        'http_proxy',
        'https_proxy',
        'all_proxy',
        'no_proxy',
    ):
        value = os.environ.get(var)
        if value:
            args.extend(['--setenv', var, value])
args.extend(['--bind', root, '/workspace', '--chdir', '/workspace', '--'])
if not command:
    net_check = (
        'test "$(readlink /proc/self/ns/net)" = "$1"'
        if share_net
        else 'test "$(readlink /proc/self/ns/net)" != "$1"'
    )
    command = ['/bin/sh', '-ec', f'''
        test "$PWD" = /workspace
        test -w .
        test ! -e /etc/passwd
        {net_check}
        grep -q ' /workspace rw,' /proc/self/mountinfo
        grep -q ' /usr ro,' /proc/self/mountinfo
        grep -q '^Seccomp:[[:space:]]*2' /proc/self/status
        test ! -e /mnt/c
    ''', 'probe', os.readlink('/proc/self/ns/net')]
os.execve(binary, args + command, {'PATH': '/usr/bin:/bin'})
