"""使用临时 RSA 密钥离线覆盖生产发布的信任边界。"""

import hashlib
import io
import json
import time
import unittest
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

if __package__:
    from . import identity
else:
    import identity


ARCHIVE = b"test release"
PREVIOUS = "1" * 40
REVISION = "a" * 40


class IdentityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.jwk = json.loads(RSAAlgorithm.to_jwk(cls.private_key.public_key()))
        cls.jwk.update(kid="test", use="sig", alg="RS256")

    def setUp(self):
        self.keys = [self.jwk]
        opener = patch.object(identity, "build_opener")
        self.fetch = opener.start().return_value.open
        self.addCleanup(opener.stop)
        self.fetch.side_effect = lambda *args, **kwargs: io.BytesIO(json.dumps({"keys": self.keys}).encode())
        now = int(time.time())
        self.claims = {
            "iss": "https://token.actions.githubusercontent.com",
            "sub": "repo:ceastld/quicker-next:environment:production", "environment": "production",
            "aud": f"urn:quicker-next:production:{PREVIOUS}:{hashlib.sha256(ARCHIVE).hexdigest()}",
            "repository": "ceastld/quicker-next", "repository_id": "1493380727",
            "repository_owner_id": "61349137", "repository_visibility": "public",
            "runner_environment": "github-hosted", "ref": "refs/heads/main",
            "workflow_ref": "ceastld/quicker-next/.github/workflows/main.yml@refs/heads/main",
            "sha": REVISION, "workflow_sha": REVISION, "event_name": "push",
            "iat": now, "nbf": now - 5, "exp": now + 300,
        }

    def sign(self, **overrides):
        return jwt.encode({**self.claims, **overrides}, self.private_key,
                          algorithm="RS256", headers={"kid": "test"})

    def reject(self, token, previous=PREVIOUS, archive=ARCHIVE):
        with self.assertRaises((ValueError, jwt.PyJWTError)):
            identity.authenticate(token, previous, archive)

    def test_push_and_manual_bootstrap(self):
        self.assertEqual(identity.authenticate(self.sign(), PREVIOUS, ARCHIVE), REVISION)
        self.fetch.assert_called_once_with("https://token.actions.githubusercontent.com/.well-known/jwks", timeout=10)
        aud = self.claims["aud"].replace(PREVIOUS, "bootstrap")
        token = self.sign(event_name="workflow_dispatch", aud=aud)
        self.assertEqual(identity.authenticate(token, "bootstrap", ARCHIVE), REVISION)

    def test_audience_binds_archive_and_previous(self):
        token = self.sign()
        self.reject(token, archive=ARCHIVE + b"!")
        self.reject(token, previous="c" * 40)
        self.reject(self.sign(aud=[self.claims["aud"]]))
        for previous in ("", "A" * 40, "0" * 39, "bootstrap\n"):
            self.reject(self.sign(aud=self.claims["aud"].replace(PREVIOUS, previous)), previous)
        self.fetch.assert_not_called()

    def test_untrusted_workflows(self):
        for field, value in {
            "repository": "another/quicker-next", "repository_id": "1",
            "repository_owner_id": "1", "repository_visibility": "private",
            "environment": "staging", "runner_environment": "self-hosted", "ref": "refs/heads/feature",
            "workflow_ref": "ceastld/quicker-next/.github/workflows/other.yml@refs/heads/main",
            "workflow_sha": PREVIOUS, "event_name": "pull_request_target",
            "iss": "https://example.org", "sub": "",
        }.items():
            with self.subTest(field=field):
                self.reject(self.sign(**{field: value}))
        for bad in ("A" * 40, "a" * 39, REVISION + "\n", 7):
            self.reject(self.sign(sha=bad, workflow_sha=bad))
        self.fetch.assert_not_called()

    def test_required_fields(self):
        for field in self.claims:
            with self.subTest(field=field):
                incomplete = dict(self.claims)
                del incomplete[field]
                token = jwt.encode(incomplete, self.private_key, algorithm="RS256", headers={"kid": "test"})
                self.reject(token)
        self.fetch.assert_not_called()

    def test_expired_old_and_future_tokens(self):
        now = self.claims["iat"]
        self.reject(self.sign(exp=now - 1))
        self.reject(self.sign(iat=now - 361, nbf=now - 361))
        self.reject(self.sign(iat=now + 60))
        self.reject(self.sign(nbf=now + 60))
        self.reject(self.sign(iat=str(now)))
        self.fetch.assert_not_called()

    def test_signature_and_key_selection(self):
        self.reject(jwt.encode(self.claims, "stub", algorithm="HS256", headers={"kid": "test"}))
        self.reject(jwt.encode(self.claims, self.private_key, algorithm="RS256"))
        self.fetch.assert_not_called()
        other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.reject(jwt.encode(self.claims, other_key, algorithm="RS256", headers={"kid": "test"}))
        for keys in ([], [self.jwk, self.jwk], [dict(self.jwk, kid="other")],
                     [dict(self.jwk, use="enc")], [dict(self.jwk, alg="RS512")], [dict(self.jwk, kty="EC")]):
            self.keys = keys
            self.reject(self.sign())


if __name__ == "__main__":
    unittest.main()
