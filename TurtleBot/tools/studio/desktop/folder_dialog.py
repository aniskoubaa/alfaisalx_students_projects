"""The Browse button: the system's own "choose a folder" window on this computer, run as a separate program.
The start folder is handed over as data (an environment variable or an argument), never pasted into a script.
"""
from .config import *  # bundle: skip
from .sync_helpers import *  # bundle: skip


BROWSE_TIMEOUT_S = 600
BROWSE_LOCK = threading.Lock()     # one folder window at a time
BROWSE_TITLE = 'Choose the folder on this computer'
BROWSE_PS = """$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = '%s'
if ($env:TB_BROWSE_START) { $d.SelectedPath = $env:TB_BROWSE_START }
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }
""" % BROWSE_TITLE


def folder_dialog_command(start, platform_name=None):
    """(argv, extra environment) of the folder window for this system, or (None, {}) when there is none."""
    platform_name = platform_name or ('win' if IS_WIN else sys.platform)
    if platform_name == 'win':
        ps = shutil.which('powershell') or shutil.which('pwsh')
        if not ps:
            return None, {}
        return [ps, '-NoProfile', '-STA', '-Command', BROWSE_PS], {'TB_BROWSE_START': start}
    if platform_name == 'darwin':
        script = ['on run argv', 'if (item 1 of argv) is "" then',
                  'return POSIX path of (choose folder with prompt "%s")' % BROWSE_TITLE, 'end if',
                  'return POSIX path of (choose folder with prompt "%s" default location (POSIX file (item 1 of argv)))'
                  % BROWSE_TITLE, 'end run']
        argv = ['osascript']
        for line in script:
            argv += ['-e', line]
        return argv + [start], {}
    if shutil.which('zenity'):
        argv = ['zenity', '--file-selection', '--directory', '--title=' + BROWSE_TITLE]
        return argv + (['--filename=' + start.rstrip('/') + '/'] if start else []), {}
    if shutil.which('kdialog'):
        return ['kdialog', '--title', BROWSE_TITLE, '--getexistingdirectory', start or os.path.expanduser('~')], {}
    return None, {}


def browse_folder(req):
    """{'ok', 'path'} for a chosen folder, {'ok', 'cancelled'} when the window was closed, {'ok': False, 'error'}."""
    stub = os.environ.get('STUDIO_FAKE_FOLDER')    # tests: answer without opening a window ('' = cancelled)
    if stub is not None:
        return {'ok': True, 'path': stub} if stub else {'ok': True, 'cancelled': True}
    start = os.path.expanduser(clean_path(req.get('start')) or '') if isinstance(req.get('start'), str) else ''
    if start and not os.path.isdir(start):
        start = ''
    argv, extra = folder_dialog_command(start)
    if not argv:
        return {'ok': False, 'error': 'no folder window on this computer: type or paste the folder path instead'}
    if not BROWSE_LOCK.acquire(blocking=False):
        return {'ok': False, 'error': 'a folder window is already open (look behind this window)'}
    try:
        r = subprocess.run(argv, capture_output=True, timeout=BROWSE_TIMEOUT_S, stdin=subprocess.DEVNULL,
                           env=dict(os.environ, **extra), **hide_flags())
    except subprocess.TimeoutExpired:
        return {'ok': True, 'cancelled': True}
    except OSError as e:
        return {'ok': False, 'error': 'could not open the folder window: %s' % e}
    finally:
        BROWSE_LOCK.release()
    path = r.stdout.decode('utf-8', 'replace').strip('\r\n')
    if r.returncode == 0 and path:
        return {'ok': True, 'path': path.rstrip('/') or '/' if not IS_WIN else path}
    err = r.stderr.decode('utf-8', 'replace').strip()
    cancelled = r.returncode == 0 or '(-128)' in err or os.path.basename(argv[0]) in ('zenity', 'kdialog') and r.returncode == 1
    if cancelled:
        return {'ok': True, 'cancelled': True}
    return {'ok': False, 'error': 'could not open the folder window: %s' % (err.splitlines() or ['unknown error'])[0]}
