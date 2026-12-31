"""The "where is my food" page for a phone on the same network: read only, off until it is switched on, on its own
port behind a secret link.

Safety: the page can never send anything to the robot. Its request handler gets the secret and a PhoneBoard (one word
and its time) and nothing else. One thread on the Studio side asks the robot for the trip state while the page is on.
"""


from .config import *  # bundle: skip
from .helpers import *  # bundle: skip
from .network_parse import *  # bundle: skip
from .notices import *  # bundle: skip
from .laptop_network import *  # bundle: skip


PHONE_PERIOD = 10.0             # s between two questions to the robot
PHONE_TICK = 0.5                # s between two looks at whether the robot is still connected
PHONE_STALE = 30.0              # s after which an answer is no longer shown
PHONE_SOCKET_TIMEOUT = 10       # s a phone may stay silent
PHONE_MAX_REQUESTS = 8          # phone connections at the same time; more are closed at once
PHONE_WORDS = {'out': 'On its way out', 'door': 'At the door', 'back': 'Coming back', 'waiting': 'Waiting to start',
               'none': 'No delivery running', 'unknown': 'Unknown'}
PHONE_HEADERS = (('Cache-Control', 'no-store'), ('Referrer-Policy', 'no-referrer'), ('X-Content-Type-Options', 'nosniff'),
                 ('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; "
                                             "form-action 'none'; frame-ancestors 'none'"))
PHONE_STYLE = (':root{color-scheme:light dark}'
               'body{font-family:system-ui,sans-serif;margin:0 auto;max-width:30em;padding:2em 1.2em;'
               'background:#fff;color:#111}'
               'h1{font-size:1.1rem;font-weight:600}.state{font-size:2.2rem;font-weight:700;margin:.6em 0}'
               '.age{color:#555}'
               '@media (prefers-color-scheme:dark){body{background:#111;color:#eee}.age{color:#aaa}}')


def phone_state(reply):
    """The key of PHONE_WORDS for one trip_state answer. Only the mission, pending and leg fields and the event names
    of the newest run are read. "door" means the robot is back and waits for the food to be taken; the wait at the
    food court is still "out"."""
    if not isinstance(reply, dict) or reply.get('ok') is not True:
        return 'unknown'
    mission, pending = reply.get('mission'), reply.get('pending')
    if mission == 'stopped':
        return 'waiting' if pending is True else 'none' if pending is False else 'unknown'
    if mission != 'running':
        return 'unknown'
    leg = reply.get('leg')
    if leg == 'outbound':
        return 'out'
    if leg in ('inbound', 'dock_retry'):
        return 'back'
    events = reply.get('events')
    if not isinstance(events, list):
        return 'unknown'
    events = [e for e in events if isinstance(e, dict)]
    if not events:      # a new mission opens its log late
        return 'waiting'
    run = events[-1].get('run')
    way, waits, started = None, False, False
    for e in events:
        if e.get('run') != run:
            continue
        name, detail = e.get('event'), str(e.get('detail', ''))
        if name in ('end', 'summary', 'alarm', 'stopped', 'refused'):   # over, in trouble, or an earlier trip's log
            return 'unknown'
        if name == 'start':
            started = True
        elif name in ('undock_start', 'undocked'):
            way = way or 'out'
        elif name in ('leg_start', 'leg_end'):
            way, waits = ('out' if detail.startswith('outbound') else 'back'), False
        elif name == 'wait_button':
            waits = True
        elif name in ('button', 'button_timeout'):
            waits = False
    if way == 'back':
        return 'door' if waits else 'back'
    if way == 'out':
        return 'out'
    return 'waiting' if started else 'unknown'


def phone_html(word, age):
    """The whole page. age: seconds since the robot was asked, or None when there is nothing to show."""
    if age is None:
        when = 'No up-to-date information from the robot.'
    elif age < 120:
        when = 'Information from %d second%s ago.' % (age, '' if int(age) == 1 else 's')
    else:
        when = 'Information from %d minutes ago.' % (age // 60)
    return ('<!doctype html><html lang="en"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta http-equiv="refresh" content="5"><title>Where is my food</title><style>%s</style></head>'
            '<body><h1>Where is my food</h1><p class="state">%s</p><p class="age">%s</p></body></html>'
            % (PHONE_STYLE, html.escape(PHONE_WORDS.get(word, PHONE_WORDS['unknown'])), html.escape(when))
            ).encode('utf-8')


class PhoneBoard:
    """The newest answer, as the phone sees it. Written by the poller, read by the request handler."""

    def __init__(self, stale=PHONE_STALE):
        self.stale = stale
        self.closed = False     # the page was switched off: nothing is served any more
        self._got = None        # (word, monotonic time, wall time), replaced as a whole

    def put(self, word, at, wall):
        self._got = (word, at, wall)

    def clear(self):
        self._got = None

    def read(self):
        """(word, age in seconds or None). Both clocks count, so a computer that slept does not look up to date."""
        got = self._got
        if got is None:
            return 'unknown', None
        word, at, wall = got
        age = max(time.monotonic() - at, time.time() - wall, 0.0)
        return (word if age <= self.stale else 'unknown'), age


def make_phone_handler(secret, board, timeout=PHONE_SOCKET_TIMEOUT):
    want = ('/p/' + secret).encode('ascii')

    class PhoneHandler(http.server.BaseHTTPRequestHandler):
        # HTTP/1.0 (the default): one request per connection. Only GET and HEAD exist; others get 501.
        server_version = 'StudioPhone'
        sys_version = ''

        def log_message(self, *a):      # the path holds the secret
            pass

        def end_headers(self):
            for k, v in PHONE_HEADERS:
                self.send_header(k, v)
            super().end_headers()

        def do_GET(self):
            if not board.closed and hmac.compare_digest(self.path.encode('utf-8', 'replace'), want):
                code, ctype, body = 200, 'text/html; charset=utf-8', phone_html(*board.read())
            else:
                code, ctype, body = 404, 'text/plain; charset=utf-8', b'not found'
            self.send_response(code)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)

        do_HEAD = do_GET

    PhoneHandler.timeout = timeout
    return PhoneHandler


class PhoneServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, address, handler, most=PHONE_MAX_REQUESTS):
        self.slots = threading.BoundedSemaphore(most)
        super().__init__(address, handler)

    def process_request(self, request, client_address):
        # counted here, before a thread and before the headers, so silent connections are capped too
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):   # a phone that went away is not worth a traceback
        pass


def phone_lan_filter(addresses):
    """The IPv4 addresses another device could use, in the given order, each once."""
    out = []
    for a in addresses:
        try:
            ip = ipaddress.IPv4Address(a)
        except ValueError:
            continue
        if not (ip.is_loopback or ip.is_link_local or ip.is_unspecified or ip.is_multicast) and str(ip) not in out:
            out.append(str(ip))
    return out


# adapters that are real hardware: not a VPN, not a virtual machine's or container's network
PHONE_WIN_PS = ("$ErrorActionPreference='SilentlyContinue'; Get-NetAdapter -Physical | Where-Object Status -eq 'Up' | "
                "Get-NetIPAddress -AddressFamily IPv4 | ForEach-Object { $_.IPAddress }; "
                "Get-NetIPAddress -AddressFamily IPv4 -IPAddress '192.168.137.1' | ForEach-Object { $_.IPAddress }")


def phone_physical_addresses():
    """The IPv4 addresses of this computer's network hardware (and of its own Windows hotspot, 192.168.137.1)."""
    if IS_WIN:
        ps = shutil.which('powershell') or 'powershell'
        return _run_quiet([ps, '-NoProfile', '-NonInteractive', '-Command', PHONE_WIN_PS], 10).split()
    if sys.platform == 'darwin':
        ports = parse_hardware_ports(_run_quiet(['networksetup', '-listallhardwareports'], 3))
        return [_run_quiet(['ipconfig', 'getifaddr', d], 2).strip() for _, d in ports]
    return [a for dev, ips in parse_ip_o4(_run_quiet(['ip', '-o', '-4', 'addr', 'show'], 3)).items()
            if os.path.exists('/sys/class/net/%s/device' % dev) for a in ips]


def phone_lan_addresses():
    """This computer's addresses on a real network, the one of the default route first. When the hardware cannot be
    told apart, every usable address. Never raises."""
    found = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(('192.0.2.1', 9))     # UDP: nothing is sent, this only picks the default route's own address
            found.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        found += [i[4][0] for i in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    except (OSError, UnicodeError):
        pass
    try:
        real = phone_lan_filter(phone_physical_addresses())
    except Exception:
        real = []
    found = phone_lan_filter(found)
    if not real:
        return found
    return [a for a in found if a in real] + [a for a in real if a not in found]


class PhonePage:
    """Switches the page on and off and keeps its board up to date. app.phone; off at every start."""

    def __init__(self, app):
        self.app = app
        # a demo with the fake robot stays on this computer (and asks Windows for no firewall rule)
        self.bind = '127.0.0.1' if app.fake else '0.0.0.0'
        self.period, self.tick, self.stale, self.timeout = PHONE_PERIOD, PHONE_TICK, PHONE_STALE, PHONE_SOCKET_TIMEOUT
        self.lock = threading.Lock()            # switching
        self.poll_lock = threading.Lock()       # one question at a time, also across off and on
        self.server = self.secret = self.board = self.stop_evt = None
        self.hosts = []                         # the addresses in the links, looked up at each switch-on

    def request(self, req):
        """POST /api/phone: {"on": true|false} switches, {} only asks. The reply is the status."""
        if 'on' in req:
            if not isinstance(req['on'], bool):
                return {'ok': False, 'error': 'on must be true or false'}
            if req['on']:
                why = self.open()
                if why:
                    return {'ok': False, 'error': why}
            else:
                self.close()
        return self.status()

    def status(self):
        with self.lock:
            server, secret, hosts = self.server, self.secret, self.hosts
        if server is None:
            return {'ok': True, 'on': False, 'urls': []}
        port = server.server_address[1]
        return {'ok': True, 'on': True, 'urls': ['http://%s:%d/p/%s' % (h, port, secret) for h in hosts]}

    def open(self):
        """Returns None, or why the page could not be switched on."""
        if self.server is not None:
            return None
        hosts = phone_lan_addresses() if self.bind == '0.0.0.0' else [self.bind]      # slow, so before the lock
        with self.lock:
            if self.app.closing:
                return 'Studio is quitting.'
            if self.server is not None:
                return None
            secret = secrets.token_urlsafe(16)
            board = PhoneBoard(self.stale)
            try:
                server = PhoneServer((self.bind, 0), make_phone_handler(secret, board, self.timeout))
            except OSError as e:
                return 'cannot open the phone page: %s' % e
            stop = threading.Event()
            self.server, self.secret, self.board, self.stop_evt = server, secret, board, stop
            self.hosts = hosts
            threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.2}, daemon=True,
                             name='phone-page').start()
            threading.Thread(target=self._poll, args=(board, stop), daemon=True, name='phone-poll').start()
        self.app.log('info', 'Phone page switched on')      # never the address: it holds the secret
        return None

    def close(self):
        with self.lock:
            server, board, stop = self.server, self.board, self.stop_evt
            self.server = self.secret = self.board = self.stop_evt = None
        if server is None:
            return
        board.closed = True
        board.clear()
        stop.set()
        server.shutdown()
        server.server_close()
        self.app.log('info', 'Phone page switched off')

    def _live(self):
        """A real robot is connected. The simulated robot of practice must never look like a delivery."""
        return self.app.bridge.connected and not self.app.bridge.practice

    def _ask(self):
        """One trip_state through the path the pages use; None when it failed."""
        try:
            reply = self.app.forward({'cmd': 'trip_state'})
            return phone_state(reply) if isinstance(reply, dict) and reply.get('ok') is True else None
        except Exception as e:
            self.app.log('warn', 'phone page: cannot read the trip state: %s' % e)
            return None

    def _poll(self, board, stop):
        next_at, gen = 0.0, None
        while not stop.is_set():
            if not self._live() or self.app.bridge.gen != gen:      # gone, or another bridge process
                board.clear()
                next_at, gen = 0.0, self.app.bridge.gen
            if self._live() and time.monotonic() >= next_at and self.poll_lock.acquire(blocking=False):
                try:
                    at, wall = time.monotonic(), time.time()        # before the question: never younger than it is
                    next_at = at + self.period
                    word = self._ask()
                    if word and self._live() and self.app.bridge.gen == gen:
                        board.put(word, at, wall)
                    else:
                        board.clear()
                        next_at = time.monotonic() + self.period    # a timeout: the robot may still be busy
                finally:
                    self.poll_lock.release()
            stop.wait(self.tick)
