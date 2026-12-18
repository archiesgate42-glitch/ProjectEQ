"""Loopback-API tussen de Manifest V3-extensie en de EFC-Engine.

    POST /v1/analyze   {"text": "...", "flow": "IN" | "OUT"}  ->  EFCResult als JSON
    POST /v1/health    lege body of {}                         ->  {"schema": "rtt.efc.health/v1", "ok": true, ...}

Beveiliging (in deze volgorde, elke fout geeft dezelfde lege 403):
    1. Bind uitsluitend op 127.0.0.1.
    2. Host-header moet exact 127.0.0.1:<poort> of localhost:<poort> zijn (anti-DNS-rebinding).
    3. Origin moet een chrome-extension://-origin zijn (optioneel vastgepind op één extensie-ID).
    4. X-RTT-Token moet gelijk zijn aan de koppelcode (bewaard in een tokenbestand met mode 0600,
       zodat de koppeling een herstart overleeft; --new-token roteert hem).
    5. Geen CORS-headers, geen Server-/Date-header: webpagina's kunnen niets lezen of herkennen.

Starten vanuit de projectroot:
    python3 -m engine.server --mock            offline, deterministische lexicon-sensor
    python3 -m engine.server                   live Ollama (llama3.2:1b) op 127.0.0.1:11434
"""

import argparse
import dataclasses
import hmac
import json
import os
import re
import stat
import secrets
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

if __package__ in (None, ""):
    # Allows `python3 engine/server.py` as well as `python3 -m engine.server`.
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine.fse import FLOW_DIRECTIONS  # noqa: E402
from engine.pipeline import EFCEngine, EFCResult  # noqa: E402

BIND_HOST = "127.0.0.1"
DEFAULT_PORT = 52817
ANALYZE_PATH = "/v1/analyze"
HEALTH_PATH = "/v1/health"
TOKEN_HEADER = "X-RTT-Token"
RESULT_SCHEMA = "rtt.efc.result/v1"
HEALTH_SCHEMA = "rtt.efc.health/v1"

REJECT_STATUS = 403
MAX_BODY_BYTES = 256 * 1024
MAX_TEXT_CHARS = 20_000
SOCKET_TIMEOUT_S = 10.0
# Chrome kills an extension service worker whose fetch() has no response after
# ~30 s, so queue wait + model call must stay well below that.
DEFAULT_QUEUE_TIMEOUT_S = 5.0
DEFAULT_LLM_TIMEOUT_S = 20.0

RE_EXTENSION_ORIGIN = re.compile(r"chrome-extension://[a-p]{32}")
RE_EXTENSION_ID = re.compile(r"[a-p]{32}")
# --token (development only): header-safe characters, long enough that a typo is not a valid token.
RE_FIXED_TOKEN = re.compile(r"[A-Za-z0-9._~-]{12,128}")
# What generate_token() produces: token_urlsafe(32) is exactly 43 characters of the URL-safe base64 alphabet.
RE_STORED_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
TOKEN_DIR_NAME = "rtt-trustlayer"
TOKEN_FILE_NAME = "token"


def generate_token() -> str:
    """256 bits uit de CSPRNG van het besturingssysteem, URL-veilig gecodeerd (43 tekens)."""
    return secrets.token_urlsafe(32)


class TokenFileError(Exception):
    """Het tokenbestand bestaat maar is niet te vertrouwen; wordt nooit stilletjes overschreven."""


def default_token_path() -> Path:
    """$XDG_CONFIG_HOME/rtt-trustlayer/token (Linux/macOS, standaard ~/.config) of %APPDATA%\\rtt-trustlayer\\token."""
    if os.name == "nt" and os.environ.get("APPDATA"):
        base = Path(os.environ["APPDATA"])
    else:
        xdg = os.environ.get("XDG_CONFIG_HOME", "")
        base = Path(xdg) if os.path.isabs(xdg) else Path.home() / ".config"  # the XDG spec ignores relative paths
    return base / TOKEN_DIR_NAME / TOKEN_FILE_NAME


def load_or_create_token(path: Path, rotate: bool = False) -> tuple[str, bool]:
    """Lees de bewaarde koppelcode, of maak er een (mode 0600). Geeft (token, nieuw_aangemaakt).

    Weigert (TokenFileError) een symlink, een niet-regulier bestand, een bestand dat groep of anderen kunnen
    lezen of schrijven (POSIX), en inhoud die geen door generate_token() gemaakte code is. Zo'n bestand kan
    door iemand anders zijn neergezet; overschrijven zou dat verbergen, dus de gebruiker beslist (--new-token).
    """
    path = Path(path)
    if not rotate:
        try:
            info = path.lstat()
        except FileNotFoundError:
            info = None
        if info is not None:
            if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
                raise TokenFileError(f"{path} is geen gewoon bestand (symlink?); verwijder het of start met --new-token")
            if os.name == "posix" and info.st_mode & 0o077:
                raise TokenFileError(f"{path} is leesbaar voor anderen (mode {stat.S_IMODE(info.st_mode):o}); "
                                     f"zet hem op 600 (chmod 600) of start met --new-token")
            token = path.read_text(encoding="ascii", errors="replace").strip()
            if not RE_STORED_TOKEN.fullmatch(token):
                raise TokenFileError(f"{path} bevat geen geldige koppelcode; start met --new-token")
            return token, False

    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    token = generate_token()
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(6)}.tmp")
    # O_EXCL + O_NOFOLLOW: never write through a planted file or link; mode 0600 from the first byte.
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(tmp, flags, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as fh:
            fh.write(token + "\n")
        os.replace(tmp, path)  # atomic: a rotation never leaves a half-written token behind
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return token, True


def fixed_token(value: str) -> str:
    """argparse-type voor --token: een vaste koppelcode voor ontwikkeling (bijv. de demo-extensie)."""
    if not RE_FIXED_TOKEN.fullmatch(value):
        raise argparse.ArgumentTypeError("12-128 tekens uit A-Z a-z 0-9 . _ ~ -")
    return value


def result_to_dict(result: EFCResult) -> dict:
    """EFCResult -> JSON-vorm. De oorspronkelijke tekst wordt niet teruggestuurd: de extensie heeft hem al."""
    data = dataclasses.asdict(result)
    data.pop("text")
    data.update(
        schema=RESULT_SCHEMA,
        ui_action=result.ui_action,
        fse_triggered=result.fse_triggered,
        injection_quarantined=result.injection_quarantined,
        was_clamped=result.was_clamped,
        delta_floored=result.delta_floored,
    )
    return data


class TrustLayerServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port: int, engine: EFCEngine, token: str, extension_id: str | None = None,
                 queue_timeout: float = DEFAULT_QUEUE_TIMEOUT_S, quiet: bool = False, sensor_kind: str = "unknown"):
        if not token:
            raise ValueError("Een lege koppelcode is niet toegestaan")
        if extension_id is not None and not RE_EXTENSION_ID.fullmatch(extension_id):
            raise ValueError(f"Ongeldig Chrome-extensie-ID: {extension_id!r} (verwacht 32 tekens a-p)")
        self.engine = engine
        self.token = token.encode("utf-8")
        self.extension_id = extension_id
        self.queue_timeout = queue_timeout
        self.quiet = quiet
        self.sensor_kind = sensor_kind
        # One analysis at a time: the local model is the bottleneck and must not be oversubscribed.
        self.engine_slot = threading.BoundedSemaphore(1)
        super().__init__((BIND_HOST, port), AnalyzeHandler)
        bound_port = self.server_address[1]
        self.port = bound_port
        self.allowed_hosts = frozenset({f"127.0.0.1:{bound_port}", f"localhost:{bound_port}"})

    def origin_allowed(self, origin: str) -> bool:
        # TODO(store-release): as soon as the Chrome Web Store assigns the extension its permanent ID, accept ONLY
        # that ID by default (bake it in as the --extension-id default) instead of any chrome-extension:// origin.
        # Today any installed extension that learns the pairing token could call the engine; the token is the only
        # barrier. Unpacked development builds then need an explicit --extension-id of their own (dynamic) ID.
        if self.extension_id is not None:
            return origin == f"chrome-extension://{self.extension_id}"
        return RE_EXTENSION_ORIGIN.fullmatch(origin) is not None

    def token_valid(self, presented: str) -> bool:
        return hmac.compare_digest(presented.encode("utf-8"), self.token)


class AnalyzeHandler(BaseHTTPRequestHandler):
    server: TrustLayerServer
    timeout = SOCKET_TIMEOUT_S

    # --- responses -------------------------------------------------------

    def send_response(self, code, message=None):
        # The stock implementation adds Server (Python version) and Date headers: both are fingerprints.
        self.log_request(code)
        self.send_response_only(code, message)

    def send_error(self, code, message=None, explain=None):
        # Malformed requests, unknown methods (incl. CORS preflight OPTIONS) and parse errors end
        # here; they get exactly the same response as a failed security check.
        self._reject()

    def _reject(self) -> None:
        self.close_connection = True
        # Requests rejected before their version is parsed count as HTTP/0.9, which would
        # suppress the status line; force it so every rejection is byte-identical.
        self.request_version = self.protocol_version
        self.send_response(REJECT_STATUS)
        self.send_header("Content-Length", "0")
        self.send_header("Connection", "close")
        self.end_headers()

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if status != 200:
            self.close_connection = True
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _client_error(self, status: int, message: str) -> None:
        """Alleen voor geauthenticeerde verzoeken: een geldige extensie mag weten wat er mis is."""
        self._send_json(status, {"error": message})

    def log_message(self, format, *args):
        if not self.server.quiet:
            super().log_message(format, *args)

    # --- security gate ---------------------------------------------------

    def _single_header(self, name: str) -> str | None:
        values = self.headers.get_all(name) or []
        return values[0] if len(values) == 1 else None

    def _authorized(self) -> bool:
        host = self._single_header("Host")
        if host is None or host not in self.server.allowed_hosts:
            return False
        origin = self._single_header("Origin")
        if origin is None or not self.server.origin_allowed(origin):
            return False
        token = self._single_header(TOKEN_HEADER)
        return token is not None and self.server.token_valid(token)

    # --- endpoint --------------------------------------------------------

    def do_POST(self):
        if not self._authorized() or self.path not in (ANALYZE_PATH, HEALTH_PATH):
            self._reject()
            return
        if self.path == HEALTH_PATH:
            self._health()
            return

        if self.headers.get("Transfer-Encoding") is not None:
            self._client_error(411, "Transfer-Encoding wordt niet ondersteund; stuur Content-Length")
            return
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            self._client_error(411, "Content-Length vereist")
            return
        try:
            length = int(length_header)
            if length < 0:
                raise ValueError
        except ValueError:
            self._client_error(400, "Ongeldige Content-Length")
            return
        if length > MAX_BODY_BYTES:
            self._client_error(413, f"Body groter dan {MAX_BODY_BYTES} bytes")
            return
        if self.headers.get_content_type() != "application/json":
            self._client_error(415, "Content-Type moet application/json zijn")
            return

        raw = self.rfile.read(length)
        if len(raw) != length:
            self._client_error(400, "Body onvolledig")
            return
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._client_error(400, "Body is geen geldige UTF-8 JSON")
            return

        error = self._validate(payload)
        if error is not None:
            self._client_error(*error)
            return

        if not self.server.engine_slot.acquire(timeout=self.server.queue_timeout):
            self._client_error(503, "Engine bezet; probeer het opnieuw")
            return
        try:
            result = self.server.engine.analyze(payload["text"], payload["flow"])
        except Exception:
            traceback.print_exc(file=sys.stderr)
            self._client_error(500, "Interne fout in de engine")
            return
        finally:
            self.server.engine_slot.release()

        self._send_json(200, result_to_dict(result))

    def _health(self) -> None:
        """Koppeltest voor de opties-pagina: zelfde poort als /v1/analyze, maar zonder modelaanroep."""
        length_header = self.headers.get("Content-Length", "0")
        if self.headers.get("Transfer-Encoding") is not None or not length_header.isdigit() or int(length_header) > 64:
            self._client_error(400, "Health verwacht een lege body of {}")
            return
        raw = self.rfile.read(int(length_header)).strip()
        if raw not in (b"", b"{}"):
            self._client_error(400, "Health verwacht een lege body of {}")
            return
        self._send_json(200, {"schema": HEALTH_SCHEMA, "ok": True, "sensor": self.server.sensor_kind})

    @staticmethod
    def _validate(payload) -> tuple[int, str] | None:
        if not isinstance(payload, dict) or set(payload) != {"text", "flow"}:
            return 400, "Verwacht exact de sleutels 'text' en 'flow'"
        text, flow = payload["text"], payload["flow"]
        if not isinstance(text, str) or not text.strip():
            return 400, "'text' moet een niet-lege string zijn"
        if len(text) > MAX_TEXT_CHARS:
            return 413, f"'text' is langer dan {MAX_TEXT_CHARS} tekens"
        if not isinstance(flow, str) or flow.upper() not in FLOW_DIRECTIONS:
            return 400, "'flow' moet 'IN' of 'OUT' zijn"
        return None


def make_server(engine: EFCEngine, token: str, port: int = DEFAULT_PORT, extension_id: str | None = None,
                queue_timeout: float = DEFAULT_QUEUE_TIMEOUT_S, quiet: bool = False,
                sensor_kind: str = "unknown") -> TrustLayerServer:
    return TrustLayerServer(port, engine, token, extension_id, queue_timeout, quiet, sensor_kind)


def build_engine(args: argparse.Namespace) -> tuple[EFCEngine, str, str]:
    """-> (engine, omschrijving voor de banner, sensorsoort voor /v1/health)."""
    if args.mock:
        from engine.lexicon import MockLLM
        return EFCEngine(MockLLM()), "mock (offline lexicon-sensor)", "mock"
    from gateway import OllamaHTTPTransport, OllamaSensor
    transport = OllamaHTTPTransport(args.ollama_url, timeout=args.llm_timeout)
    return EFCEngine(OllamaSensor(transport, model=args.model)), f"ollama {args.model} @ {args.ollama_url}", "ollama"


def format_banner(server: TrustLayerServer, token: str, sensor: str, fixed: bool = False,
                  token_path: Path | None = None, token_created: bool = False) -> str:
    origin = (f"alleen chrome-extension://{server.extension_id}" if server.extension_id
              else "elke chrome-extension:// origin (pin met --extension-id)")
    if fixed:
        note = f"header {TOKEN_HEADER}; VASTE ONTWIKKELCODE via --token: zichtbaar in de proceslijst, niet voor productie"
    elif token_path is not None:
        state = "NIEUW aangemaakt, plak hem in de opties van de extensie" if token_created else "bewaard; al gekoppeld blijft gekoppeld"
        note = f"header {TOKEN_HEADER}; {state}\n               bestand {token_path}  (--new-token roteert)"
    else:
        note = f"header {TOKEN_HEADER}; plak hem in de opties van de extensie"
    return "\n".join((
        "R.T.T. TrustLayer: engine-API",
        f"  endpoint     http://{BIND_HOST}:{server.port}{ANALYZE_PATH}   (alleen loopback)",
        f"  sensor       {sensor}",
        f"  extensie     {origin}",
        f"  koppelcode   {token}",
        f"               {note}",
    ))


def build_parser() -> argparse.ArgumentParser:
    from gateway import DEFAULT_MODEL, DEFAULT_URL

    parser = argparse.ArgumentParser(description="R.T.T. TrustLayer loopback-API")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"poort op 127.0.0.1 (standaard {DEFAULT_PORT}, 0 = vrije poort)")
    parser.add_argument("--mock", action="store_true", help="offline lexicon-sensor in plaats van Ollama")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Ollama-model (standaard {DEFAULT_MODEL})")
    parser.add_argument("--ollama-url", default=DEFAULT_URL, help="Ollama /api/chat (alleen loopback)")
    parser.add_argument("--llm-timeout", type=float, default=DEFAULT_LLM_TIMEOUT_S, help="timeout per modelaanroep in seconden")
    parser.add_argument("--extension-id", default=None, help="accepteer alleen deze Chrome-extensie (32 tekens a-p)")
    parser.add_argument("--quiet", action="store_true", help="geen toegangslog op stderr")
    parser.add_argument("--token", type=fixed_token, default=None,
                        help="vaste koppelcode i.p.v. het tokenbestand (alleen ontwikkeling, bijv. demo-token-123)")
    parser.add_argument("--token-file", type=Path, default=None,
                        help="pad van het tokenbestand (standaard $XDG_CONFIG_HOME/rtt-trustlayer/token)")
    parser.add_argument("--new-token", action="store_true",
                        help="maak een nieuwe koppelcode (de extensie moet daarna opnieuw gekoppeld worden)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.token and (args.new_token or args.token_file):
        parser.error("--token gaat niet samen met --new-token of --token-file")

    token_path, created = None, False
    if args.token:
        token = args.token
    else:
        token_path = args.token_file or default_token_path()
        try:
            token, created = load_or_create_token(token_path, rotate=args.new_token)
        except (TokenFileError, OSError) as exc:
            print(f"R.T.T. TrustLayer: koppelcode niet beschikbaar: {exc}", file=sys.stderr)
            return 2

    engine, sensor, sensor_kind = build_engine(args)
    server = make_server(engine, token, args.port, args.extension_id, quiet=args.quiet, sensor_kind=sensor_kind)
    print(format_banner(server, token, sensor, fixed=args.token is not None, token_path=token_path,
                        token_created=created), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
