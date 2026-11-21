"""Offline regression checks. No credentials or live model calls are used."""

from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock
from email.message import Message
from urllib.error import HTTPError

from PIL import Image

import cloud_label as lab


FIELD_KEYS = (
    "inventoryCode", "model", "materialName", "version", "package", "batch",
    "quantity", "productionDate", "dateCode", "traceNo", "boxNo",
)


def fields(**updates):
    values = dict.fromkeys(FIELD_KEYS)
    values.update(updates)
    return values


class EndpointTests(unittest.TestCase):
    def test_workspace_endpoint_accepts_only_expected_api_path(self):
        expected = "https://ws-test123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
        self.assertEqual(lab.validate_base_url(expected), expected)

    def test_legacy_official_endpoint(self):
        url = "https://dashscope.aliyuncs.com/compatible-mode/v1"
        self.assertEqual(lab.validate_base_url(url), url)

    def test_untrusted_endpoints_rejected_before_any_request(self):
        urls = (
            "http://dashscope.aliyuncs.com/compatible-mode/v1",
            "https://dashscope.aliyuncs.com.evil.example/compatible-mode/v1",
            "https://user:password@dashscope.aliyuncs.com/compatible-mode/v1",
            "https://dashscope.aliyuncs.com:444/compatible-mode/v1",
            "https://dashscope.aliyuncs.com/compatible-mode/v1?key=secret",
            "https://dashscope.aliyuncs.com/compatible-mode/v1#secret",
            "https://ws-test123.cn-beijing.maas.aliyuncs.com/other-path",
            "https://ws-test123.evil.example/compatible-mode/v1",
            "https://127.0.0.1/compatible-mode/v1",
        )
        for url in urls:
            with self.subTest(url=url), self.assertRaises(lab.LabError):
                lab.validate_base_url(url)

    def test_redirect_handler_refuses_credential_forwarding(self):
        handler = lab.NoRedirect()
        result = handler.redirect_request(None, None, 302, "Found", {}, "https://evil.example")
        self.assertIsNone(result)


class ImageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.directory = Path(self.temporary.name)

    def tearDown(self):
        self.temporary.cleanup()

    def test_resize_preserves_aspect_and_original_file(self):
        source = self.directory / "long-label.png"
        Image.new("RGB", (2560, 1280), "white").save(source)
        original = source.read_bytes()
        prepared = lab.prepare_image(source)
        self.assertEqual((prepared.width, prepared.height), (1280, 640))
        self.assertEqual(source.read_bytes(), original)
        self.assertEqual(prepared.source_sha256, hashlib.sha256(original).hexdigest())
        with Image.open(io.BytesIO(prepared.data)) as output:
            self.assertEqual(output.format, "JPEG")
            self.assertEqual(output.size, (1280, 640))

    def test_small_image_is_not_upscaled(self):
        source = self.directory / "small.png"
        Image.new("RGB", (200, 100), "white").save(source)
        prepared = lab.prepare_image(source)
        self.assertEqual((prepared.width, prepared.height), (200, 100))

    def test_transparent_background_is_white(self):
        source = self.directory / "alpha.png"
        Image.new("RGBA", (60, 40), (0, 0, 0, 0)).save(source)
        prepared = lab.prepare_image(source)
        with Image.open(io.BytesIO(prepared.data)) as output:
            self.assertEqual(output.mode, "RGB")
            self.assertTrue(all(channel >= 250 for channel in output.getpixel((20, 20))))

    def test_exif_rotation_applied(self):
        source = self.directory / "rotated.jpg"
        image = Image.new("RGB", (20, 40), "white")
        exif = image.getexif()
        exif[274] = 6
        image.save(source, exif=exif)
        prepared = lab.prepare_image(source)
        self.assertEqual((prepared.width, prepared.height), (40, 20))
        with Image.open(io.BytesIO(prepared.data)) as output:
            self.assertNotIn(274, output.getexif())


class FieldValidationTests(unittest.TestCase):
    def test_preserves_identifiers_and_week_code_without_date_conversion(self):
        values = fields(model="PCSR2512BR010M6", batch="20-MI261028A03",
                        quantity="00400", boxNo="0005", dateCode="2644")
        actual = lab.validate_fields(json.dumps(values))
        self.assertEqual(actual, values)
        self.assertIsNone(actual["productionDate"])

    def test_missing_fields_rejected(self):
        with self.assertRaises(lab.LabError):
            lab.validate_fields('{"model":"PART-1"}')

    def test_extra_fields_rejected(self):
        with self.assertRaises(lab.LabError):
            lab.validate_fields(fields(extra="unexpected"))

    def test_duplicate_field_rejected(self):
        document = json.dumps(fields())
        document = document[:-1] + ', "model": "PART-1"}'
        with self.assertRaises(lab.LabError):
            lab.validate_fields(document)

    def test_invalid_scalar_types_rejected(self):
        for value in (123, True, [], {}, 1.2):
            with self.subTest(value=value), self.assertRaises(lab.LabError):
                lab.validate_fields(fields(model=value))

    def test_controls_and_oversized_fields_rejected(self):
        for value in ("PART\n1", "PART\x001", "A" * 257):
            with self.subTest(value=repr(value)), self.assertRaises(lab.LabError):
                lab.validate_fields(fields(model=value))

    def test_ambiguous_wrapped_or_trailing_documents_rejected(self):
        document = json.dumps(fields())
        for invalid in ("```json\n" + document + "\n```", document + " {}", "[]"):
            with self.subTest(document=invalid), self.assertRaises(lab.LabError):
                lab.validate_fields(invalid)

    def test_nonfinite_json_rejected(self):
        with self.assertRaises(lab.LabError):
            lab.validate_fields(json.dumps(fields()).replace('"quantity": null', '"quantity": NaN'))


class FakeResponse(io.BytesIO):
    pass


class FakeOpener:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.requests = []

    def open(self, request, timeout=None):
        self.requests.append((request, timeout))
        if self.error:
            raise self.error
        data = self.response if isinstance(self.response, bytes) else json.dumps(self.response).encode()
        return FakeResponse(data)


def completion(values=None, **updates):
    result = {
        "choices": [{"finish_reason": "stop", "message": {
            "content": json.dumps(values if values is not None else fields(model="PART-1"))
        }}],
        "usage": {"prompt_tokens": 3000, "completion_tokens": 200},
    }
    result.update(updates)
    return result


class RequestTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.image = Path(self.temporary.name) / "test-label.png"
        Image.new("RGB", (80, 40), "white").save(self.image)
        self.config = lab.Config("https://dashscope.aliyuncs.com/compatible-mode/v1")
        self.key = "sk-test-not-a-real-credential"

    def tearDown(self):
        self.temporary.cleanup()

    def test_complete_response_and_strict_request_contract(self):
        opener = FakeOpener(completion())
        result = lab.extract_label(self.image, self.config, self.key, opener)
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["fields"]["model"], "PART-1")
        self.assertEqual(len(opener.requests), 1)
        request, timeout = opener.requests[0]
        self.assertEqual(timeout, 30)
        self.assertEqual(request.full_url, self.config.base_url + "/chat/completions")
        self.assertEqual(request.get_header("Authorization"), "Bearer " + self.key)
        body = json.loads(request.data)
        self.assertIs(body["enable_thinking"], False)
        self.assertIs(body["stream"], False)
        schema = body["response_format"]["json_schema"]
        self.assertIs(schema["strict"], True)
        self.assertIs(schema["schema"]["additionalProperties"], False)
        self.assertEqual(set(schema["schema"]["required"]), set(FIELD_KEYS))
        self.assertEqual(schema["schema"]["properties"]["dateCode"]["type"], ["string", "null"])
        self.assertNotIn("max_tokens", body)
        image_url = body["messages"][0]["content"][0]["image_url"]["url"]
        self.assertTrue(image_url.startswith("data:image/jpeg;base64,"))
        self.assertIn("不能推算", body["messages"][0]["content"][1]["text"])
        self.assertGreaterEqual(result["total_ms"], result["request_ms"])
        self.assertEqual(result["usage"]["input_tokens"], 3000)
        self.assertAlmostEqual(result["usage"]["estimated_cost_cny"], 0.00294)
        self.assertNotIn(self.key, json.dumps(result))
        self.assertNotIn("base64", json.dumps(result))

    def test_truncated_or_refused_response_never_becomes_success(self):
        for reason in ("length", "content_filter", None):
            response = completion()
            response["choices"][0]["finish_reason"] = reason
            with self.subTest(reason=reason):
                result = lab.extract_label(self.image, self.config, self.key, FakeOpener(response))
                self.assertEqual(result["status"], "error")
                self.assertNotIn("fields", result)
        response = completion()
        response["choices"][0]["message"]["refusal"] = "Cannot comply"
        result = lab.extract_label(self.image, self.config, self.key, FakeOpener(response))
        self.assertEqual(result["status"], "error")

    def test_missing_duplicate_or_invalid_response_is_rejected(self):
        for response in (b"{", b'{"choices":[],"choices":[]}', b"[]", b"{}"):
            with self.subTest(response=response):
                result = lab.extract_label(self.image, self.config, self.key, FakeOpener(response))
                self.assertEqual(result["status"], "error")
                self.assertNotIn("fields", result)

    def test_response_size_limit(self):
        result = lab.extract_label(self.image, self.config, self.key,
                                   FakeOpener(b" " * (lab.MAX_RESPONSE_BYTES + 1)))
        self.assertEqual(result["error"]["code"], "response_oversized")

    def test_http_error_redacts_body_credentials_and_url(self):
        for status in (302, 400, 401, 403, 404, 429, 503):
            raw_body = {"error": {"message": self.key + " PRIVATE-LABEL-TEXT",
                                   "code": "InvalidApiKey"}, "request_id": "req-safe123"}
            headers = Message()
            headers["Location"] = "https://evil.example/?credential=" + self.key
            error = HTTPError("https://example.test/?key=" + self.key, status,
                              self.key, headers, io.BytesIO(json.dumps(raw_body).encode()))
            opener = FakeOpener(error=error)
            with self.subTest(status=status):
                result = lab.extract_label(self.image, self.config, self.key, opener)
                self.assertEqual(result["status"], "error")
                self.assertEqual(result["error"]["http_status"], status)
                self.assertEqual(result["error"]["provider_code"], "InvalidApiKey")
                self.assertEqual(result["error"]["request_id"], "req-safe123")
                serialized = json.dumps(result)
                self.assertNotIn(self.key, serialized)
                self.assertNotIn("PRIVATE-LABEL-TEXT", serialized)
                self.assertNotIn("example.test", serialized)
                self.assertEqual(len(opener.requests), 1)

    def test_timeout_does_not_retry_or_print_exception(self):
        opener = FakeOpener(error=TimeoutError(self.key))
        result = lab.extract_label(self.image, self.config, self.key, opener)
        self.assertEqual(result["error"]["code"], "timeout")
        self.assertEqual(len(opener.requests), 1)
        self.assertNotIn(self.key, json.dumps(result))

    def test_invalid_endpoint_stops_before_transport(self):
        opener = FakeOpener(completion())
        invalid = lab.Config("https://evil.example/compatible-mode/v1")
        result = lab.extract_label(self.image, invalid, self.key, opener)
        self.assertEqual(result["status"], "error")
        self.assertEqual(opener.requests, [])

    def test_usage_bool_is_not_an_integer_token_count(self):
        result = lab.extract_label(self.image, self.config, self.key, FakeOpener(completion(
            usage={"prompt_tokens": True, "completion_tokens": 1})))
        self.assertEqual(result["status"], "success")
        self.assertIsNone(result["usage"]["input_tokens"])
        self.assertIsNone(result["usage"]["estimated_cost_cny"])


class SummaryTests(unittest.TestCase):
    def test_failures_count_separately_and_do_not_improve_latency(self):
        result = lab.summarize([
            {"status": "success", "total_ms": 2000,
             "usage": {"estimated_cost_cny": 0.003}},
            {"status": "error", "total_ms": 1},
            {"status": "success", "total_ms": 4000,
             "usage": {"estimated_cost_cny": 0.004}},
        ])
        self.assertEqual(result["attempts"], 3)
        self.assertEqual(result["successes"], 2)
        self.assertEqual(result["failures"], 1)
        self.assertEqual(result["successful_total_median_ms"], 3000)
        self.assertEqual(result["successful_total_max_ms"], 4000)
        self.assertEqual(result["requests_with_unknown_cost"], 1)
        self.assertAlmostEqual(result["known_estimated_cost_cny"], 0.007)

    def test_all_failed_has_no_success_latency(self):
        result = lab.summarize([{"status": "error", "total_ms": 1}])
        self.assertEqual(result["successes"], 0)
        self.assertIsNone(result["successful_total_median_ms"])
        self.assertIsNone(result["successful_total_max_ms"])


if __name__ == "__main__":
    unittest.main()
