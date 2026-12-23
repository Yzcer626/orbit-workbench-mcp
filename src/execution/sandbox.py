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


root, platform, *command = sys.argv[1:]
if platform == 'win32':
    require('microsoft-standard-wsl2' in os.uname().release.lower())
    actual = subprocess.check_output(['/usr/bin/wslpath', '-w', '.'], text=True).strip()
    require(actual.lower() == root.lower())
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
for directory in ('/usr', '/bin', '/lib', '/lib64'):
    if os.path.exists(directory):
        args.extend(['--ro-bind', directory, directory])
args.extend(['--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
             '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp',
             '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin',
             '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'GIT_TERMINAL_PROMPT', '0',
             '--setenv', 'GIT_LITERAL_PATHSPECS', '1', '--setenv', 'GIT_OPTIONAL_LOCKS', '0',
             '--bind', root, '/workspace', '--chdir', '/workspace', '--'])
if not command:
    command = ['/bin/sh', '-ec', '''
        test "$PWD" = /workspace
        test -w .
        test ! -e /etc/passwd
        test "$(readlink /proc/self/ns/net)" != "$1"
        grep -q ' /workspace rw,' /proc/self/mountinfo
        grep -q ' /usr ro,' /proc/self/mountinfo
        grep -q '^Seccomp:[[:space:]]*2' /proc/self/status
        test ! -e /mnt/c
    ''', 'probe', os.readlink('/proc/self/ns/net')]
os.execve(binary, args + command, {'PATH': '/usr/bin:/bin'})
