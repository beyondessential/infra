"""Which auth values /etc/tamanu/env carries, given the operator config and the env already there."""

import base64
import re
import unittest
from pathlib import Path

from test_clone_restore import render

ENV = Path(__file__).resolve().parent.parent / "roles/tamanu-single-common/templates/env.j2"
CENTRAL = "https://central.example"


def env(config=None, current=None, server_type="central"):
    results = []
    for source, content in (("/etc/tamanu/current/production.json5", config), ("/etc/tamanu/env", current)):
        if content is not None:
            results.append({"source": source, "content": base64.b64encode(content.encode()).decode()})
    rendered = render(
        ENV,
        gather_facts=True,
        timezone="Pacific/Auckland",
        salt="pepper",
        tamanu_server_type=server_type,
        tamanu_version="2.66.1",
        tamanu_frontend_version="2.66.1",
        tamanu_db_user="tamanu",
        tamanu_db_name="tamanu",
        tamanu_central_canonical_url=CENTRAL,
        tamanu_env_contents={"results": results},
    )
    return dict(re.findall(r"^(AUTH_\w+|CANONICAL_HOST_NAME|AWS_\w+)=(.*)$", rendered, re.MULTILINE))


class TheAuthValues(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.derived = env()

    def test_a_new_server_gets_every_derived_value(self):
        self.assertEqual(set(self.derived), {"AUTH_SECRET", "AUTH_REFRESH_TOKEN_SECRET", "CANONICAL_HOST_NAME"})
        self.assertEqual(self.derived["CANONICAL_HOST_NAME"], CENTRAL)

    def test_config_holding_the_derived_values_gets_the_same_values(self):
        config = (
            f'{{\n  canonicalHostName: "{CENTRAL}",\n  auth: {{\n'
            f'    secret: "{self.derived["AUTH_SECRET"]}",\n'
            f'    refreshToken: {{ secret: "{self.derived["AUTH_REFRESH_TOKEN_SECRET"]}" }},\n  }},\n}}'
        )
        self.assertEqual(env(config), self.derived)

    def test_config_setting_different_values_keeps_them_out_of_env(self):
        config = '{\n  canonicalHostName: "https://other.example",\n  auth: { secret: "a", refreshToken: { secret: "b" } },\n}'
        self.assertEqual(env(config), {})

    def test_a_secret_after_a_nested_block_still_counts(self):
        config = '{\n  auth: {\n    refreshToken: { secret: "b" },\n    secret: "a",\n  },\n}'
        self.assertNotIn("AUTH_SECRET", env(config))

    def test_unrelated_and_commented_secrets_do_not_count(self):
        config = '{\n  // auth: { secret: "old" },\n  /* canonicalHostName: "x", */\n  oauth: { secret: "x" },\n}'
        self.assertEqual(env(config), self.derived)

    def test_a_value_already_in_env_is_kept(self):
        current = "AUTH_SECRET=kept\nAUTH_REFRESH_TOKEN_SECRET=kept-refresh\nCANONICAL_HOST_NAME=https://kept.example\n"
        config = '{\n  auth: { secret: "a", refreshToken: { secret: "b" } },\n}'
        self.assertEqual(
            env(config, current),
            {"AUTH_SECRET": "kept", "AUTH_REFRESH_TOKEN_SECRET": "kept-refresh", "CANONICAL_HOST_NAME": "https://kept.example"},
        )

    def test_a_facility_gets_only_the_auth_secret(self):
        self.assertEqual(env(server_type="facility"), {"AUTH_SECRET": self.derived["AUTH_SECRET"]})

    def test_an_empty_value_in_env_is_not_kept(self):
        self.assertNotIn("AUTH_SECRET", env('{ auth: { secret: "a" } }', "AUTH_SECRET=\n"))
        self.assertEqual(env(None, "AUTH_SECRET=\n")["AUTH_SECRET"], self.derived["AUTH_SECRET"])


class TheS3Keys(unittest.TestCase):
    CONFIG = '{\n  s3: {\n    accessKeyId: "AKIAEXAMPLE",\n    "secretAccessKey": "abc/def+ghi",\n  },\n}'

    def s3(self, config=None, current=None, server_type="central"):
        return {k: v for k, v in env(config, current, server_type).items() if k.startswith("AWS_")}

    def test_config_keys_are_copied(self):
        self.assertEqual(
            self.s3(self.CONFIG), {"AWS_ACCESS_KEY_ID": "AKIAEXAMPLE", "AWS_SECRET_ACCESS_KEY": "abc/def+ghi"}
        )

    def test_keys_stay_once_config_drops_them(self):
        current = "AWS_ACCESS_KEY_ID=AKIAEXAMPLE\nAWS_SECRET_ACCESS_KEY=abc/def+ghi\n"
        self.assertEqual(self.s3("{}", current), self.s3(self.CONFIG))

    def test_config_wins_over_env(self):
        current = "AWS_ACCESS_KEY_ID=old\nAWS_SECRET_ACCESS_KEY=old\n"
        self.assertEqual(self.s3(self.CONFIG, current), self.s3(self.CONFIG))

    def test_only_the_s3_block_counts(self):
        config = (
            '{\n  backups: { accessKeyId: "other", secretAccessKey: "other" },\n'
            '  s3: { ips: { bucketName: "b" }, accessKeyId: "AKIAEXAMPLE", secretAccessKey: "abc/def+ghi" },\n}'
        )
        self.assertEqual(self.s3(config), self.s3(self.CONFIG))
        self.assertEqual(self.s3('{ s3: { ips: { accessKeyId: "nested" } } }'), {})

    def test_none_without_keys_or_on_a_facility(self):
        self.assertEqual(self.s3(), {})
        self.assertEqual(self.s3('{\n  // s3: { accessKeyId: "x" },\n}'), {})
        self.assertEqual(self.s3(self.CONFIG, server_type="facility"), {})


if __name__ == "__main__":
    unittest.main()
