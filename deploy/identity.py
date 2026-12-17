"""校验 GitHub Actions 交付的 Quicker Next 生产发布包。"""

import hashlib
import json
import re
import time
from urllib.request import HTTPRedirectHandler, build_opener

import jwt
from jwt.algorithms import RSAAlgorithm


ISSUER = "https://token.actions.githubusercontent.com"
JWKS_URL = ISSUER + "/.well-known/jwks"
MAX_AGE = 360
COMMIT = re.compile(r"[0-9a-f]{40}")
WORKFLOW = {
    "repository": "ceastld/quicker-next",
    "repository_id": "1493380727",
    "repository_owner_id": "61349137",
    "repository_visibility": "public",
    "runner_environment": "github-hosted",
    "environment": "production",
    "ref": "refs/heads/main",
    "workflow_ref": "ceastld/quicker-next/.github/workflows/main.yml@refs/heads/main",
}


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _signing_key(kid):
    # 每次发布重新取公钥以支持轮换。只向固定的 HTTPS 地址请求，不接受令牌指定的地址。
    with build_opener(_NoRedirect()).open(JWKS_URL, timeout=10) as response:
        keys = json.load(response)["keys"]
    matches = [key for key in keys if key.get("kid") == kid]
    if len(matches) != 1:
        raise ValueError("找不到唯一的 GitHub 签名公钥")
    key = matches[0]
    if (key.get("kty") != "RSA" or key.get("use", "sig") != "sig"
            or key.get("alg", "RS256") != "RS256"):
        raise ValueError("GitHub 公钥用途或算法不符")
    return RSAAlgorithm.from_jwk(json.dumps(key))


def _check_claims(claims, audience):
    if claims.get("aud") != audience or claims.get("iss") != ISSUER:
        raise ValueError("签发方或发布目标不匹配")
    if any(claims.get(field) != expected for field, expected in WORKFLOW.items()):
        raise ValueError("仓库、分支、执行环境或工作流不匹配")
    if claims.get("event_name") not in ("push", "workflow_dispatch"):
        raise ValueError("不允许此触发事件发布")
    revision = claims.get("sha")
    if not isinstance(revision, str) or not COMMIT.fullmatch(revision) or claims.get("workflow_sha") != revision:
        raise ValueError("工作流与提交版本不匹配")
    if not isinstance(claims.get("sub"), str) or not claims["sub"]:
        raise ValueError("缺少工作流主体")
    if any(type(claims.get(name)) is not int for name in ("iat", "nbf", "exp")):
        raise ValueError("令牌时间字段无效")
    now = time.time()
    if not (now - MAX_AGE <= claims["iat"] <= now and claims["nbf"] <= now < claims["exp"]):
        raise ValueError("令牌已过期或尚未生效")
    return revision


def authenticate(token: str, previous: str, archive: bytes) -> str:
    """返回已签名的提交号。调用方须在切换版本的锁内再次核对 previous。"""
    if previous != "bootstrap" and not COMMIT.fullmatch(previous):
        raise ValueError("上一版本格式无效")
    digest = hashlib.sha256(archive).hexdigest()
    audience = f"urn:quicker-next:production:{previous}:{digest}"
    header = jwt.get_unverified_header(token)
    kid = header.get("kid")
    if header.get("alg") != "RS256" or not isinstance(kid, str) or not kid:
        raise ValueError("令牌的算法或密钥标识无效")

    # 先过滤明显无关的请求，避免无谓的外网访问。只有验签通过的声明才能授权。
    _check_claims(jwt.decode(token, options={"verify_signature": False}), audience)
    verified = jwt.decode(
        token, _signing_key(kid), algorithms=["RS256"], issuer=ISSUER, audience=audience,
        options={"require": ["exp", "iat", "nbf", "sub", "iss", "aud"]},
    )
    return _check_claims(verified, audience)
