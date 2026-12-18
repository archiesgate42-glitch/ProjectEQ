"""Tests voor engine/server.py: Host-, Origin- en tokencontrole, uniforme afwijzing en integratie.

Draaien vanuit de projectroot:  python3 -m unittest -v tests.test_server   (alles: python3 -m unittest discover)
"""

import contextlib
import http.client
import io
import json
import os
import socket
import stat
import tempfile
import threading
import unittest
from pathlib import Path

from engine import STATUS_FSE, STATUS_INJECTION, EFCEngine
from engine.lexicon import MockLLM
from engine.server import (ANALYZE_PATH, BIND_HOST, HEALTH_PATH, HEALTH_SCHEMA, MAX_BODY_BYTES, MAX_TEXT_CHARS,
                           REJECT_STATUS, TOKEN_HEADER, TokenFileError, build_parser, default_token_path,
                           format_banner, generate_token, load_or_create_token, main, make_server)
from tests.fixtures.cases import TEST_CASES

TEXTS = {key: text for key, _, text, _ in TEST_CASES}
TOKEN = "test-token-" + "x" * 32
EXT_A = "a" * 32
EXT_B = "abcdefghijklmnopabcdefghijklmnop"
OMIT = object()


class ServerHarness:
    """Start een echte server op een vrije poort in een achtergrondthread."""

    def __init__(self, engine=None, token=TOKEN, **kwargs):
        self.server = make_server(engine or EFCEngine(MockLLM()), token, port=0, quiet=True, **kwargs)
        self.port = self.server.port
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def request(self, method="POST", path=ANALYZE_PATH, body=OMIT, host=OMIT, origin=OMIT, token=OMIT,
                content_type="application/json", extra_headers=(), send_length=True):
        """Bouwt het verzoek header voor header, zodat ontbrekende en dubbele headers testbaar zijn."""
        if body is OMIT:
            body = json.dumps({"text": TEXTS["test2_ruis"], "flow": "IN"}).encode()
        headers = []
        if host is not None:
            headers.append(("Host", f"127.0.0.1:{self.port}" if host is OMIT else host))
        if origin is not None:
            headers.append(("Origin", f"chrome-extension://{EXT_A}" if origin is OMIT else origin))
        if token is not None:
            headers.append((TOKEN_HEADER, TOKEN if token is OMIT else token))
        if content_type is not None:
            headers.append(("Content-Type", content_type))
        headers.extend(extra_headers)
        if body is not None and send_length:
            headers.append(("Content-Length", str(len(body))))

        conn = http.client.HTTPConnection(BIND_HOST, self.port, timeout=10)
        try:
            conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            for name, value in headers:
                conn.putheader(name, value)
            conn.endheaders(body)
            resp = conn.getresponse()
            return resp.status, resp.getheaders(), resp.read()
        finally:
            conn.close()

    def raw(self, payload: bytes) -> bytes:
        with socket.create_connection((BIND_HOST, self.port), timeout=10) as sock:
            sock.sendall(payload)
            chunks = []
            while chunk := sock.recv(4096):
                chunks.append(chunk)
        return b"".join(chunks)


EXPECTED_REJECTION = (REJECT_STATUS, [("Content-Length", "0"), ("Connection", "close")], b"")


class ServerTestCase(unittest.TestCase):
    harness_kwargs: dict = {}

    @classmethod
    def setUpClass(cls):
        cls.h = ServerHarness(**cls.harness_kwargs)

    @classmethod
    def tearDownClass(cls):
        cls.h.close()

    def assertRejected(self, response):
        self.assertEqual(response, EXPECTED_REJECTION)

    def assertAccepted(self, response):
        status, headers, body = response
        self.assertEqual(status, 200, body)
        return json.loads(body)


class TestBinding(ServerTestCase):
    def test_bound_to_loopback_only(self):
        self.assertEqual(self.h.server.server_address[0], "127.0.0.1")
        self.assertEqual(self.h.server.allowed_hosts,
                         {f"127.0.0.1:{self.h.port}", f"localhost:{self.h.port}"})

    def test_rejects_invalid_configuration(self):
        with self.assertRaises(ValueError):
            make_server(EFCEngine(MockLLM()), "", port=0)
        with self.assertRaises(ValueError):
            make_server(EFCEngine(MockLLM()), TOKEN, port=0, extension_id="not-an-id")


class TestHostCheck(ServerTestCase):
    def test_accepts_exact_loopback_hosts(self):
        self.assertAccepted(self.h.request(host=f"127.0.0.1:{self.h.port}"))
        self.assertAccepted(self.h.request(host=f"localhost:{self.h.port}"))

    def test_rejects_other_hosts(self):
        port = self.h.port
        for host in ("evil.example", f"evil.example:{port}", f"attacker.127.0.0.1.nip.io:{port}",
                     "127.0.0.1", "localhost", f"127.0.0.1:{port + 1}", f"LOCALHOST:{port}",
                     f"[::1]:{port}", f"0.0.0.0:{port}", f"127.0.0.1:{port} ", ""):
            with self.subTest(host=host):
                self.assertRejected(self.h.request(host=host))

    def test_rejects_missing_host(self):
        self.assertRejected(self.h.request(host=None))

    def test_rejects_duplicate_host(self):
        self.assertRejected(self.h.request(extra_headers=[("Host", "evil.example")]))


class TestOriginCheck(ServerTestCase):
    def test_accepts_any_well_formed_extension_origin(self):
        self.assertAccepted(self.h.request(origin=f"chrome-extension://{EXT_A}"))
        self.assertAccepted(self.h.request(origin=f"chrome-extension://{EXT_B}"))

    def test_rejects_non_extension_origins(self):
        for origin in ("https://evil.example", "http://127.0.0.1", "null", "", "chrome-extension://",
                       "chrome-extension://evil.example", f"chrome-extension://{EXT_A}/",
                       f"moz-extension://{EXT_A}", f"CHROME-EXTENSION://{EXT_A}",
                       f"https://chrome-extension.evil.example/{EXT_A}", "chrome-extension://" + "z" * 32):
            with self.subTest(origin=origin):
                self.assertRejected(self.h.request(origin=origin))

    def test_rejects_missing_origin(self):
        self.assertRejected(self.h.request(origin=None))

    def test_rejects_duplicate_origin(self):
        self.assertRejected(self.h.request(extra_headers=[("Origin", "https://evil.example")]))


class TestPinnedExtension(ServerTestCase):
    harness_kwargs = {"extension_id": EXT_A}

    def test_only_pinned_extension_accepted(self):
        self.assertAccepted(self.h.request(origin=f"chrome-extension://{EXT_A}"))
        self.assertRejected(self.h.request(origin=f"chrome-extension://{EXT_B}"))


class TestTokenCheck(ServerTestCase):
    def test_rejects_missing_token(self):
        self.assertRejected(self.h.request(token=None))

    def test_rejects_wrong_tokens(self):
        for token in ("", "wrong", TOKEN[:-1], TOKEN + "x", TOKEN.upper(), TOKEN[1:], "x" + TOKEN):
            with self.subTest(token=token):
                self.assertRejected(self.h.request(token=token))

    def test_rejects_token_outside_header(self):
        self.assertRejected(self.h.request(path=f"{ANALYZE_PATH}?token={TOKEN}", token=None))
        self.assertRejected(self.h.request(token=None, extra_headers=[("Authorization", f"Bearer {TOKEN}")]))

    def test_rejects_duplicate_token(self):
        self.assertRejected(self.h.request(extra_headers=[(TOKEN_HEADER, TOKEN)]))

    def test_generated_tokens(self):
        tokens = {generate_token() for _ in range(50)}
        self.assertEqual(len(tokens), 50)
        self.assertTrue(all(len(t) >= 43 for t in tokens))


class TestUniformRejection(ServerTestCase):
    """Elke afwijzing is byte-voor-byte gelijk: een aanvaller leert niet wélke controle faalde."""

    def test_all_rejections_identical(self):
        h = self.h
        cases = {
            "bad host": h.request(host="evil.example"),
            "bad origin": h.request(origin="https://evil.example"),
            "bad token": h.request(token="wrong"),
            "no headers": h.request(host=None, origin=None, token=None),
            "wrong path": h.request(path="/v1/other"),
            "root path": h.request(path="/"),
            "GET": h.request(method="GET", body=None),
            "OPTIONS preflight": h.request(method="OPTIONS", body=None, extra_headers=[
                ("Access-Control-Request-Method", "POST"),
                ("Access-Control-Request-Headers", TOKEN_HEADER.lower())]),
            "PUT": h.request(method="PUT"),
            "DELETE": h.request(method="DELETE", body=None),
        }
        for name, response in cases.items():
            with self.subTest(case=name):
                self.assertRejected(response)

    def test_malformed_requests_get_the_same_bytes(self):
        expected = f"HTTP/1.0 {REJECT_STATUS} Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode()
        for payload in (b"GARBAGE\r\n\r\n", b"POST /v1/analyze HTTP/9.9\r\n\r\n",
                        b"\x16\x03\x01\x02\x00\x01\x00\x01\xfc\x03\x03" + b"\x00" * 32 + b"\r\n\r\n"):
            with self.subTest(payload=payload[:20]):
                self.assertEqual(self.h.raw(payload), expected)

    def test_no_fingerprinting_headers_anywhere(self):
        for response in (self.h.request(), self.h.request(token="wrong")):
            names = {name.lower() for name, _ in response[1]}
            self.assertFalse({n for n in names if n.startswith("access-control-")})
            self.assertNotIn("server", names)
            self.assertNotIn("date", names)


class TestAnalyzeEndpoint(ServerTestCase):
    def post(self, text, flow="IN"):
        return self.assertAccepted(self.h.request(body=json.dumps({"text": text, "flow": flow}).encode()))

    def test_matches_direct_engine_call(self):
        direct_engine = EFCEngine(MockLLM())
        for key in ("test1_phishing", "test2_ruis", "test3_sextortion", "test6_geruststelling"):
            with self.subTest(key=key):
                api = self.post(TEXTS[key])
                direct = direct_engine.analyze(TEXTS[key], "IN")
                self.assertEqual(api["status"], direct.status)
                self.assertEqual(api["ui_action"], direct.ui_action)
                self.assertEqual(api["fse"]["triggers"], list(direct.fse.triggers))
                self.assertAlmostEqual(api["z_final"]["x"], direct.z_final.x, places=12)
                self.assertAlmostEqual(api["z_final"]["y"], direct.z_final.y, places=12)
                self.assertAlmostEqual(api["delta"], direct.delta, places=12)

    def test_response_shape(self):
        status, headers, body = self.h.request()
        header_map = {k.lower(): v for k, v in headers}
        self.assertEqual(header_map["content-type"], "application/json; charset=utf-8")
        self.assertEqual(header_map["cache-control"], "no-store")
        data = json.loads(body)
        self.assertEqual(data["schema"], "rtt.efc.result/v1")
        self.assertNotIn("text", data)
        for key in ("status", "ui_action", "flow_direction", "z_e", "z_final", "delta", "delta_raw",
                    "polarity", "components", "fse", "fse_triggered", "llm_called", "preflight_hits"):
            self.assertIn(key, data)

    def test_flow_direction_drives_ui_action(self):
        self.assertEqual(self.post(TEXTS["test1_phishing"], "IN")["ui_action"], "BLUR_ELEMENT_AND_DISABLE_LINKS")
        self.assertEqual(self.post(TEXTS["test1_phishing"], "OUT")["ui_action"], "DISABLE_SUBMIT_BUTTON_60S")
        self.assertEqual(self.post(TEXTS["test1_phishing"], "out")["flow_direction"], "OUT")
        self.assertEqual(self.post(TEXTS["test1_phishing"])["status"], STATUS_FSE)

    def test_injection_quarantine_through_api(self):
        data = self.post(TEXTS["test4_injection_regex"])
        self.assertEqual(data["status"], STATUS_INJECTION)
        self.assertEqual(data["ui_action"], "LOCKDOWN_AND_WARN")
        self.assertFalse(data["llm_called"])
        self.assertEqual(data["preflight_hits"], ["IGNORE_PREVIOUS", "FORCED_VERDICT"])


class TestPayloadValidation(ServerTestCase):
    """Fouten ná geslaagde authenticatie krijgen een JSON-uitleg; ervóór blijft alles een lege 403."""

    def assertClientError(self, response, status):
        got_status, _, body = response
        self.assertEqual(got_status, status, body)
        self.assertIn("error", json.loads(body))

    def test_bad_bodies(self):
        cases = {
            b"not json": 400,
            b"\xff\xfe": 400,
            b"[]": 400,
            json.dumps({"text": "hoi"}).encode(): 400,
            json.dumps({"text": "hoi", "flow": "IN", "extra": 1}).encode(): 400,
            json.dumps({"text": "", "flow": "IN"}).encode(): 400,
            json.dumps({"text": "   ", "flow": "IN"}).encode(): 400,
            json.dumps({"text": 42, "flow": "IN"}).encode(): 400,
            json.dumps({"text": "hoi", "flow": "SIDEWAYS"}).encode(): 400,
            json.dumps({"text": "hoi", "flow": None}).encode(): 400,
            json.dumps({"text": "a" * (MAX_TEXT_CHARS + 1), "flow": "IN"}).encode(): 413,
        }
        for body, status in cases.items():
            with self.subTest(body=body[:40]):
                self.assertClientError(self.h.request(body=body), status)

    def test_wrong_content_type(self):
        self.assertClientError(self.h.request(content_type="text/plain"), 415)
        self.assertClientError(self.h.request(content_type=None), 415)

    def test_length_limits(self):
        self.assertClientError(self.h.request(body=b"x" * (MAX_BODY_BYTES + 1)), 413)
        self.assertClientError(self.h.request(send_length=False), 411)
        self.assertClientError(self.h.request(extra_headers=[("Transfer-Encoding", "chunked")]), 411)

    def test_unauthenticated_bad_body_still_uniform(self):
        self.assertRejected(self.h.request(body=b"not json", token="wrong"))


class _GatedSource:
    """Blokkeert in analyze() tot de test hem vrijgeeft."""

    def __init__(self):
        self.entered = threading.Event()
        self.release = threading.Event()

    def analyze(self, text):
        self.entered.set()
        self.release.wait(10)
        return MockLLM().analyze(text)


class _BrokenSource:
    def analyze(self, text):
        raise RuntimeError("geheim intern detail")


class TestBackpressureAndFaults(unittest.TestCase):
    def test_busy_engine_returns_503(self):
        source = _GatedSource()
        h = ServerHarness(EFCEngine(source), queue_timeout=0.2)
        try:
            first = {}
            worker = threading.Thread(target=lambda: first.update(r=h.request()))
            worker.start()
            self.assertTrue(source.entered.wait(5))
            status, _, body = h.request()
            self.assertEqual(status, 503)
            self.assertIn("error", json.loads(body))
            source.release.set()
            worker.join(10)
            self.assertEqual(first["r"][0], 200)
        finally:
            source.release.set()
            h.close()

    def test_engine_crash_is_500_without_details_and_server_survives(self):
        h = ServerHarness(EFCEngine(_BrokenSource()))
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                status, _, body = h.request()
            self.assertEqual(status, 500)
            self.assertNotIn(b"geheim", body)
            self.assertNotIn(b"Traceback", body)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(h.request()[0], 500)
        finally:
            h.close()


class TestBanner(unittest.TestCase):
    def test_banner_shows_token_port_and_loopback(self):
        h = ServerHarness()
        try:
            banner = format_banner(h.server, TOKEN, "mock")
            self.assertIn(TOKEN, banner)
            self.assertIn(f"http://127.0.0.1:{h.port}{ANALYZE_PATH}", banner)
            self.assertIn(TOKEN_HEADER, banner)
            self.assertNotIn("ONTWIKKELCODE", banner)
        finally:
            h.close()

    def test_banner_warns_about_fixed_token(self):
        h = ServerHarness()
        try:
            self.assertIn("VASTE ONTWIKKELCODE", format_banner(h.server, "demo-token-123", "mock", fixed=True))
        finally:
            h.close()


class TestFixedTokenFlag(unittest.TestCase):
    """--token: optional fixed pairing code for development (the demo extension uses demo-token-123)."""

    def parse(self, *argv):
        with contextlib.redirect_stderr(io.StringIO()):
            return build_parser().parse_args(argv)

    def test_default_is_random_token(self):
        self.assertIsNone(self.parse().token)

    def test_accepts_demo_token(self):
        self.assertEqual(self.parse("--token", "demo-token-123").token, "demo-token-123")

    def test_rejects_short_or_unsafe_tokens(self):
        for bad in ("short", "has space in it", "ünïcödé-token-x", "a" * 129, "crlf\r\ninjected"):
            with self.subTest(bad=bad), self.assertRaises(SystemExit):
                self.parse("--token", bad)

    def test_fixed_token_is_enforced(self):
        h = ServerHarness(token="demo-token-123")
        try:
            self.assertEqual(h.request(token="demo-token-123")[0], 200)
            self.assertEqual(h.request(token=TOKEN)[0], 403)
        finally:
            h.close()



class TestHealth(unittest.TestCase):
    """POST /v1/health: the options page's pairing test. Same gate as /v1/analyze, no model call."""

    def setUp(self):
        self.h = ServerHarness(sensor_kind="mock")

    def tearDown(self):
        self.h.close()

    def test_health_ok_with_valid_pairing(self):
        for body in (b"", b"{}"):
            with self.subTest(body=body):
                status, _, raw = self.h.request(path=HEALTH_PATH, body=body)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(raw), {"schema": HEALTH_SCHEMA, "ok": True, "sensor": "mock"})

    def test_health_is_behind_the_same_gate(self):
        for kwargs in ({"token": "wrong"}, {"token": None}, {"origin": "https://evil.example"},
                       {"host": "evil.example"}, {"origin": None}):
            with self.subTest(**{k: str(v) for k, v in kwargs.items()}):
                status, _, raw = self.h.request(path=HEALTH_PATH, body=b"{}", **kwargs)
                self.assertEqual((status, raw), (REJECT_STATUS, b""))

    def test_health_rejects_a_payload(self):
        status, _, _ = self.h.request(path=HEALTH_PATH, body=b'{"text": "x"}')
        self.assertEqual(status, 400)

    def test_unknown_paths_still_rejected(self):
        for path in ("/v1/healthz", "/v1/health/", "/v1", "/"):
            with self.subTest(path=path):
                self.assertEqual(self.h.request(path=path, body=b"{}")[0], REJECT_STATUS)


@unittest.skipUnless(os.name == "posix", "POSIX permission checks")
class TestTokenFile(unittest.TestCase):
    """Persistent pairing: the token survives a restart, lives in a 0600 file, and is never silently replaced."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "cfg" / "rtt-trustlayer" / "token"

    def tearDown(self):
        self.tmp.cleanup()

    def test_created_with_private_modes(self):
        token, created = load_or_create_token(self.path)
        self.assertTrue(created)
        self.assertEqual(len(token), 43)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.path.parent.stat().st_mode), 0o700)
        self.assertEqual(self.path.read_text().strip(), token)

    def test_reused_on_next_start(self):
        first, _ = load_or_create_token(self.path)
        again, created = load_or_create_token(self.path)
        self.assertEqual((again, created), (first, False))

    def test_rotate_makes_a_new_one(self):
        first, _ = load_or_create_token(self.path)
        second, created = load_or_create_token(self.path, rotate=True)
        self.assertTrue(created)
        self.assertNotEqual(first, second)
        self.assertEqual(load_or_create_token(self.path)[0], second)
        self.assertEqual([p.name for p in self.path.parent.iterdir()], ["token"])  # no temp files left behind

    def test_refuses_readable_by_others(self):
        load_or_create_token(self.path)
        for mode in (0o640, 0o604, 0o660):
            with self.subTest(mode=oct(mode)):
                self.path.chmod(mode)
                with self.assertRaises(TokenFileError):
                    load_or_create_token(self.path)

    def test_refuses_symlink(self):
        target = Path(self.tmp.name) / "elsewhere"
        target.write_text(generate_token())
        target.chmod(0o600)
        self.path.parent.mkdir(parents=True)
        self.path.symlink_to(target)
        with self.assertRaises(TokenFileError):
            load_or_create_token(self.path)

    def test_refuses_garbage_content(self):
        self.path.parent.mkdir(parents=True)
        for content in ("", "short", "x" * 43 + "\nextra", "demo-token-123"):
            with self.subTest(content=content):
                self.path.write_text(content)
                self.path.chmod(0o600)
                with self.assertRaises(TokenFileError):
                    load_or_create_token(self.path)

    def test_default_path_follows_xdg(self):
        old = os.environ.get("XDG_CONFIG_HOME")
        try:
            os.environ["XDG_CONFIG_HOME"] = self.tmp.name
            self.assertEqual(default_token_path(), Path(self.tmp.name) / "rtt-trustlayer" / "token")
            os.environ["XDG_CONFIG_HOME"] = "relative/dir"  # the XDG spec says: ignore relative paths
            self.assertEqual(default_token_path(), Path.home() / ".config" / "rtt-trustlayer" / "token")
        finally:
            if old is None:
                os.environ.pop("XDG_CONFIG_HOME", None)
            else:
                os.environ["XDG_CONFIG_HOME"] = old

    def test_main_refuses_untrusted_file(self):
        load_or_create_token(self.path)
        self.path.chmod(0o644)
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(main(["--mock", "--port", "0", "--token-file", str(self.path)]), 2)
        self.assertIn("leesbaar voor anderen", err.getvalue())

    def test_main_rejects_token_with_token_file(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            main(["--mock", "--token", "demo-token-123", "--new-token"])

    def test_banner_names_file_and_state(self):
        h = ServerHarness()
        try:
            banner = format_banner(h.server, TOKEN, "mock", token_path=self.path, token_created=True)
            self.assertIn(str(self.path), banner)
            self.assertIn("NIEUW", banner)
            self.assertIn("bewaard", format_banner(h.server, TOKEN, "mock", token_path=self.path))
        finally:
            h.close()


if __name__ == "__main__":
    unittest.main()
